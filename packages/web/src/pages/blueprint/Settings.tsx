/**
 * A blueprint's settings, one save bar for all of them: where its files come from (written here, a git repo with its
 * host, repository, branch, pinned commit, account and HTTPS, or files on Core; the paths it reads), what it manages
 * (resources, secrets, user groups and roles, script steps, only some tags, delete what the files leave out, Commit
 * writing back), its alert while changes wait, when a push applies it (git only), and its webhook.
 */
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { read } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { store } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { useCanChange } from '../../lib/access';
import { useMediaQuery } from '../../lib/media';
import { ALERT_WORDS } from '../../lib/alert-words';
import { Columns } from '../../components/page';
import { BoolRow, FormRow, FormSection, ListRow, SaveBar, SelectRow, TextRow, useDraft } from '../../components/ConfigForm';
import { SchedulesLink, WhenToDeploy } from '../../components/DeploySafety';
import { WebhookRows } from '../../components/RunParts';
import { hookVerbs, sourceOf, sourceWords, type BlueprintConfig, type Source } from './model';
import { lower, t } from '../../i18n';

/** Where the files come from: three choices (a select on a phone, where the row does not fit), or the one it is for someone who may only read. */
function SourceRow({ source, words, onChange }: { source: Source; words: string; onChange: (v: Source) => void }) {
  const canChange = useCanChange();
  const wide = useMediaQuery('(min-width: 640px)');
  const choices: { value: Source; label: string }[] = [
    { value: 'ui', label: t('blueprint.writtenHere') },
    { value: 'git', label: t('blueprint.inAGitRepo') },
    { value: 'host', label: t('blueprint.filesOnCore') },
  ];
  return (
    <FormRow label={t('blueprint.theFilesAre')}>
      {canChange && wide ? (
        <SegmentedControl<Source> aria-label={t('blueprint.theFilesAre')} size="sm" value={source} onValueChange={onChange}>
          {choices.map((c) => (
            <SegmentedControlItem key={c.value} value={c.value}>
              {c.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      ) : canChange ? (
        <Select<Source> items={choices} value={source} onValueChange={(v) => v !== null && onChange(v)}>
          <SelectTrigger size="sm" aria-label={t('blueprint.theFilesAre')} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {choices.map((c) => (
              <SelectItem key={c.value} value={c.value}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span className="py-1.5 text-ui text-foreground">{words}</span>
      )}
    </FormRow>
  );
}

export function SettingsTab(p: { id: string; c: BlueprintConfig; save: (c: Record<string, unknown>) => Promise<unknown> }) {
  const d = useDraft<BlueprintConfig>(p.c);
  const source = sourceOf(d.draft);
  const accounts = useRead(() => read('ListGitAccounts', {}), [], { fallback: [] });
  const tags = useValue(store.tags).map((x) => x.name);
  const pick = (v: Source) => {
    d.set('files_on_host', v === 'host');
    if (v !== 'git') d.set('repo', '');
    else if (!d.draft.repo) d.set('repo', 'owner/repo');
  };
  return (
    <div className="grid gap-4">
      <Columns
        main={
          <>
            <FormSection title={t('blueprint.source')} description={t('blueprint.whereTheFilesComeFrom')}>
              <SourceRow source={source} words={sourceWords(d.draft)} onChange={pick} />
              {source === 'git' ? (
                <>
                  <TextRow d={d} k="git_provider" label={t('blueprint.gitHost')} placeholder="github.com" mono dependent />
                  <TextRow d={d} k="repo" label={t('blueprint.repository')} placeholder="owner/name" mono dependent />
                  <TextRow d={d} k="branch" label={t('blueprint.branch')} placeholder={t('blueprint.main')} mono dependent />
                  <TextRow
                    d={d}
                    k="commit"
                    label={t('blueprint.pinACommit')}
                    placeholder={t('blueprint.followsTheBranch')}
                    mono
                    dependent
                  />
                  <SelectRow
                    d={d}
                    k="git_account"
                    label={t('blueprint.account')}
                    options={[
                      { value: '', label: t('blueprint.noneAPublicRepo') },
                      ...(accounts.value ?? [])
                        .filter((a) => a.domain === (d.draft.git_provider || 'github.com'))
                        .map((a) => ({ value: a.username, label: a.username })),
                    ]}
                    dependent
                  />
                  <BoolRow d={d} k="git_https" label={t('blueprint.cloneOverHttps')} dependent />
                </>
              ) : null}
              {source !== 'ui' ? (
                <ListRow
                  d={d}
                  k="paths"
                  label={t('blueprint.resourcePaths')}
                  placeholder={source === 'git' ? t('blueprint.vigilOrAYamlFile') : t('blueprint.etcVigilResources')}
                  line={source === 'git' ? t('blueprint.filesOrFoldersInThe') : t('blueprint.filesOrFoldersOnCore')}
                />
              ) : null}
            </FormSection>
            <FormSection title={t('blueprint.whatItManages')}>
              <BoolRow d={d} k="manage_resources" label={t('blueprint.resources')} />
              <BoolRow d={d} k="include_secrets" label={t('blueprint.variables')} />
              <BoolRow d={d} k="manage_user_groups" label={t('blueprint.userGroups')} />
              <BoolRow d={d} k="script_steps" label={t('blueprint.scriptSteps')} line={t('blueprint.scriptStepsLine')} />
              <ListRow
                d={d}
                k="only_tags"
                label={t('blueprint.onlyWithTags')}
                placeholder={t('blueprint.addATag')}
                suggestions={tags}
                line={t('blueprint.onlyResourcesCarryingEveryOne2')}
              />
              <BoolRow d={d} k="delete" label={t('blueprint.deleteWhatTheFilesLeave')} line={t('blueprint.offResourcesMissingFromThe')} />
              <BoolRow d={d} k="managed" label={t('blueprint.managed')} line={t('blueprint.commitWritesEverythingBackInto')} />
            </FormSection>
            <FormSection title={t('blueprint.alerts')}>
              <BoolRow
                d={d}
                k="alert_while_pending"
                label={t('blueprint.alertWhileChangesArePending')}
                line={t('blueprint.aTolowercaseAlertResolvedOnce', { toLowerCase: lower(ALERT_WORDS.BlueprintChangesPending ?? '') })}
              />
            </FormSection>
            {source === 'git' ? <WhenToDeploy d={d} kind="blueprint" links={<SchedulesLink />} /> : null}
            <WebhookRows d={d} kind="blueprint" id={p.id} verbs={hookVerbs()} />
          </>
        }
      />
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
