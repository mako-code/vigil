/**
 * The compose flow's step 1 (AppNew.tsx): where the compose file comes from, as choice cards. An image app and an
 * import lead to their own pages.
 */
import { ContainerIcon, DownloadIcon, FolderOpenIcon, LinkIcon, PenIcon, TemplateIcon } from '@/etro/ui/icons';
import { useUser } from '../../lib/store';
import { Choice, Choices, type FlowStep } from '../../components/NewFlow';
import { t } from '../../i18n';
import { gitHostIcon } from './parts';
import { sourceWord, type AppDraft, type SourceChoice } from './draft';

function SourceBody({ d }: { d: AppDraft }) {
  const admin = !!useUser()?.admin;
  const { appOn, githubAccounts } = d.git;
  return (
    <Choices label={t('apps.source')} value={d.choice} onChange={(v) => d.setChoice(v as SourceChoice)} min={240}>
      <Choice
        value="git"
        icon={gitHostIcon()}
        title="GitHub"
        line={
          appOn
            ? t('apps.yourRepositoriesThroughTheGithub')
            : githubAccounts.length
              ? t('apps.yourRepositoriesThroughUsernameV', {
                  username: githubAccounts[0]!.username,
                  v: githubAccounts.length > 1 ? ' ' + t('apps.andNMore', { n: githubAccounts.length - 1 }) : '',
                })
              : t('apps.anyPublicRepositoryBySearch')
        }
      />
      <Choice value="url" icon={LinkIcon} title={t('apps.anyGitHost')} line={t('apps.anyRepositorySAddressHosted')} />
      <Choice value="host" icon={FolderOpenIcon} title={t('apps.aFolderOnTheServer')} line={t('apps.composeFilesAlreadyOnThe')} />
      <Choice value="template" icon={TemplateIcon} title={t('apps.aTemplate')} line={t('apps.templateExamples')} />
      <Choice value="ui" icon={PenIcon} title={t('apps.writeItHere')} line={t('apps.aComposeFileKeptIn')} />
      <Choice value="image" icon={ContainerIcon} title={t('apps.fromAnImage')} line={t('apps.fromAnImageLine')} />
      {admin ? (
        <Choice value="import" icon={DownloadIcon} title={t('apps.importFromAnotherTool')} line={t('apps.importFromAnotherToolLine')} />
      ) : null}
    </Choices>
  );
}

export const sourceStep = (d: AppDraft): FlowStep => ({
  id: 'source',
  title: t('apps.source'),
  ask: t('apps.whereTheComposeFileComes'),
  done: sourceWord(d.source),
  body: <SourceBody d={d} />,
});
