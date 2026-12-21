/**
 * A build's settings, one save bar for all of them: where it runs; where the Dockerfile is (written here, a git repo
 * with its host, account, repository, branch, pinned commit and HTTPS, or files on the host it builds on; the context
 * and the Dockerfile's path; a command before the build); the image's name, its extra tag and which tags each build
 * gets (the next build's tags, as Core works them out); the registries it is pushed to; its version and whether it
 * counts up; its arguments, labels, extra flags, buildx and secret interpolation; when a push builds it and its webhook
 * (git only); its links.
 */
import { Token } from '../../components/app-parts';
import { stableText } from '../../lib/drafts';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { NumberField, NumberFieldDecrement, NumberFieldGroup, NumberFieldIncrement, NumberFieldInput } from '@/etro/ui/number-field';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { PlusIcon, TrashIcon } from '@/etro/ui/icons';
import { read } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { useCanChange } from '../../lib/access';
import { useMediaQuery } from '../../lib/media';
import { BoolRow, CodeRow, FormRow, FormSection, ListRow, SaveBar, TextField, TextRow, useDraft } from '../../components/ConfigForm';
import { GitFields } from '../../components/GitFields';
import { RunsOnRow } from '../../components/RunsOn';
import { SchedulesLink, WhenToDeploy } from '../../components/DeploySafety';
import { HookAddresses } from '../../components/WebhookUrls';
import { SecretTextRow } from '../../components/SecretsLock';
import { FaultNotice } from '../../components/FaultNotice';
import { sourceOf, type Build, type Registry, type Source, type Ver } from './model';
import { locale, Msg, t } from '../../i18n';

const SOURCE_WORDS: Record<Source, () => string> = {
  ui: () => t('build.writtenHere2'),
  git: () => t('build.gitRepo'),
  host: () => t('build.filesOnHost'),
};

export function SettingsTab({ b, save }: { b: Build; save: (c: Record<string, unknown>) => Promise<unknown> }) {
  const d = useDraft<Record<string, any>>(b.config);
  const canChange = useCanChange();
  const source = sourceOf(d.draft);
  // where the Dockerfile is: three choices in a row, a select on a phone (the row does not fit there)
  const wide = useMediaQuery('(min-width: 640px)');
  const sourceChoices = (['ui', 'git', 'host'] as const).map((value) => ({ value, label: SOURCE_WORDS[value]() }));
  const flags = useRead(() => read('ListCommonBuildFlags'), [], { fallback: [] });
  const accounts = useRead(() => read('ListRegistryAccountsFromConfig'), [], { fallback: [] });
  const hooks = useRead(() => read('GetWebhookUrls', { target: { type: 'Build', id: b.id } }), [b.id]);
  const images = useRead(() => read('GetBuildImages', { build: b.id }), [b.id, stableText(b.config)]);
  const ver: Ver = d.draft.version ?? { major: 0, minor: 0, patch: 0 };
  const setVer = (k: keyof Ver, v: number | null) => d.set('version', { ...ver, [k]: Math.max(0, Math.round(v ?? 0)) });
  const regs: Registry[] = d.draft.registries ?? [];
  const setReg = (i: number, k: keyof Registry, v: string) =>
    d.set(
      'registries',
      regs.map((r, j) => (j === i ? { ...r, [k]: v } : r)),
    );
  const accountsFor = (domain: string) => (accounts.value ?? []).find((r) => r.domain === domain)?.accounts.map((a) => a.username) ?? [];
  const pick = (v: Source) => {
    d.set('files_on_host', v === 'host');
    if (v !== 'git') d.set('repo', '');
    else if (!d.draft.repo) d.set('repo', 'owner/repo');
  };
  const nextTags = images.value?.next_tags ?? [];

  return (
    <div className="grid gap-5">
      <FormSection title={t('build.whereItRuns')}>
        <RunsOnRow d={d} />
      </FormSection>

      <FormSection title={t('build.source')}>
        <FormRow label={t('build.dockerfileComesFrom')} description={t('build.writtenHereAGitRepo')}>
          {canChange && wide ? (
            <SegmentedControl<Source> aria-label={t('build.dockerfileComesFrom')} size="sm" value={source} onValueChange={pick}>
              {sourceChoices.map((c) => (
                <SegmentedControlItem key={c.value} value={c.value}>
                  {c.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          ) : canChange ? (
            <Select<Source> items={sourceChoices} value={source} onValueChange={(v) => v !== null && pick(v)}>
              <SelectTrigger size="sm" aria-label={t('build.dockerfileComesFrom')} className="w-full">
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
          ) : (
            <span className="py-1.5 text-ui text-foreground">{SOURCE_WORDS[source]()}</span>
          )}
        </FormRow>
        {source === 'git' ? <GitFields d={d} dependent /> : null}
        {source !== 'ui' ? (
          <>
            <TextRow
              d={d}
              k="build_path"
              label={source === 'host' ? t('build.folderOnTheHost') : t('build.buildContext')}
              placeholder={source === 'host' ? t('build.srvApp') : '.'}
              line={source === 'host' ? t('build.theBuildContextAnAbsolute') : t('build.theFolderInTheRepo')}
              mono
            />
            <TextRow
              d={d}
              k="dockerfile_path"
              label={t('build.dockerfile')}
              placeholder={t('build.dockerfile')}
              line={t('build.relativeToTheBuildContext')}
              mono
            />
          </>
        ) : null}
        <CodeRow
          d={d}
          k="before_build"
          path={['command']}
          label={t('build.beforeTheBuild')}
          lang="shell"
          placeholder={t('build.npmRunGenerate')}
          line={t('build.runsInTheCheckoutBefore')}
        />
      </FormSection>

      <FormSection title={t('build.image')}>
        <TextRow
          d={d}
          k="image_name"
          label={t('build.imageName')}
          placeholder={b.name.toLowerCase()}
          line={t('build.emptyUsesTheBuildS')}
          mono
        />
        <TextRow d={d} k="image_tag" label={t('build.extraTag')} placeholder={t('build.arm64')} line={t('build.alsoTaggedAsIsAnd')} mono />
        <BoolRow d={d} k="tag_latest" label={t('build.tagLatest')} />
        <BoolRow d={d} k="tag_version" label={t('build.tagTheVersion')} line={t('build.text')} />
        <BoolRow d={d} k="tag_commit" label={t('build.tagTheCommit')} line={t('build.theShortHashOfThe')} />
        {nextTags.length ? (
          <FormRow label={t('build.theNextBuildIsTagged')}>
            <span className="flex min-w-0 flex-wrap gap-1.5">
              {nextTags.map((x) => (
                <Badge key={x} variant="secondary" className="font-mono">
                  {x}
                </Badge>
              ))}
            </span>
          </FormRow>
        ) : images.fault ? (
          <FormRow label={t('build.theNextBuildIsTagged')}>
            <FaultNotice of={images} inline />
          </FormRow>
        ) : null}
      </FormSection>

      <FormSection title={t('build.registries')} description={t('build.eachBuildIsPushedTo')}>
        <div className="grid gap-2 px-5 py-3">
          {regs.map((r, i) => (
            <div key={i} className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
              <TextField
                ariaLabel={t('build.registry')}
                value={r.domain}
                onInput={(v) => setReg(i, 'domain', v)}
                placeholder="registry.example.com"
                mono
              />
              <TextField
                ariaLabel={t('build.account')}
                value={r.account}
                onInput={(v) => setReg(i, 'account', v)}
                placeholder={accountsFor(r.domain)[0] ?? t('build.account2')}
                mono
              />
              <TextField
                ariaLabel={t('build.organization')}
                value={r.organization}
                onInput={(v) => setReg(i, 'organization', v)}
                placeholder={t('build.organizationOptional')}
                mono
              />
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('build.removeRegistry')}
                title={t('build.removeRegistry')}
                className="in-data-readonly:hidden"
                onClick={() =>
                  d.set(
                    'registries',
                    regs.filter((_, j) => j !== i),
                  )
                }
              >
                <TrashIcon aria-hidden="true" />
              </Button>
            </div>
          ))}
          {!regs.length && !canChange ? <span className="text-ui text-muted-foreground">{t('build.keptWhereItBuilt')}</span> : null}
          {accounts.fault ? <FaultNotice of={accounts} inline /> : null}
          <div className="in-data-readonly:hidden">
            <Button
              variant="outline"
              size="sm"
              onClick={() => d.set('registries', [...regs, { domain: 'docker.io', account: '', organization: '' }])}
            >
              <PlusIcon aria-hidden="true" />
              {t('build.addARegistry')}
            </Button>
          </div>
        </div>
      </FormSection>

      <FormSection title={t('build.version')}>
        <FormRow label={t('build.version')} description={t('build.theNextBuildAddsOne')}>
          {canChange ? (
            <span className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['major', t('build.major')],
                  ['minor', t('build.minor')],
                  ['patch', t('build.patch')],
                ] as const
              ).map(([k, label], i) => (
                <span key={k} className="inline-flex items-center gap-1.5">
                  {i ? (
                    <span aria-hidden="true" className="text-ui text-muted-foreground">
                      .
                    </span>
                  ) : null}
                  <NumberField locale={locale()} value={ver[k]} onValueChange={(v) => setVer(k, v)} min={0} step={1} className="w-28">
                    <NumberFieldGroup>
                      <NumberFieldDecrement />
                      <NumberFieldInput aria-label={label} />
                      <NumberFieldIncrement />
                    </NumberFieldGroup>
                  </NumberField>
                </span>
              ))}
            </span>
          ) : (
            <span className="py-1.5 font-mono text-ui tabular-nums">{[ver.major, ver.minor, ver.patch].join('.')}</span>
          )}
        </FormRow>
        <BoolRow d={d} k="bump_version" label={t('build.countUpEachBuild')} />
      </FormSection>

      <FormSection title={t('build.buildArguments')}>
        <CodeRow
          d={d}
          k="build_args"
          label={t('build.buildArgs')}
          lang="env"
          placeholder={t('build.nodeEnvProduction')}
          line={<Msg k="build.buildArgKeyValueA" values={{ code: (inner) => <Token>{inner}</Token> }} />}
        />
        <CodeRow
          d={d}
          k="secret_args"
          label={t('build.secretArgs')}
          lang="env"
          placeholder={t('build.npmTokenNpmToken')}
          line={<Msg k="build.buildkitSecretsRunMountType" values={{ code: (inner) => <Token>{inner}</Token> }} />}
        />
        <CodeRow d={d} k="labels" label={t('build.labels')} lang="env" placeholder={t('build.orgOpencontainersImageSourceHttps')} />
        <ListRow d={d} k="extra_args" label={t('build.extraBuildArguments')} placeholder="--no-cache" suggestions={flags.value ?? []} />
        <BoolRow d={d} k="use_buildx" label={t('build.buildWithBuildx')} />
        <BoolRow d={d} k="skip_secret_interp" label={t('build.leaveNameAsWritten')} />
      </FormSection>

      {source === 'git' ? (
        <>
          <WhenToDeploy d={d} kind="build" links={<SchedulesLink />} />
          <FormSection title={t('build.webhook')} description={t('build.yourGitHostTellsVigil')}>
            <BoolRow d={d} k="webhook_enabled" label={t('build.buildOnPush')} />
            {d.draft.webhook_enabled ? (
              <>
                <FormRow label={t('build.address')} layout="stack" dependent>
                  {hooks.value?.providers.github.build ? (
                    <HookAddresses rows={[{ what: t('build.buildOnPush'), url: hooks.value.providers.github.build }]} />
                  ) : hooks.fault ? (
                    <FaultNotice of={hooks} inline />
                  ) : null}
                </FormRow>
                <SecretTextRow
                  d={d}
                  k="webhook_secret"
                  label={t('build.secretForThisBuild')}
                  line={t('build.overridesCoreSWebhookSecret')}
                  dependent
                />
              </>
            ) : null}
          </FormSection>
        </>
      ) : null}

      <FormSection title={t('build.links')}>
        <ListRow d={d} k="links" label={t('build.links')} placeholder="https://…" />
      </FormSection>

      <SaveBar
        dirty={d.dirty}
        count={Object.keys(d.changes).length}
        onReset={d.reset}
        conflict={d.conflictBar}
        onSave={() => save(d.changes)}
      />
    </div>
  );
}
