/**
 * "The new app" beside the compose flow's steps (AppNew.tsx): the app as it will be, a row per choice (a choice still
 * to come says its step), what is still needed. On the last step, which says how it deploys, it leaves out the command
 * it runs as.
 */
import { ContainerIcon, FolderOpenIcon, LinkIcon, PenIcon, RocketIcon, TemplateIcon } from '@/etro/ui/icons';
import { TYPE_ICON, type Icon } from '../../lib/icons';
import { Summary, type SummaryRow } from '../../components/NewFlow';
import { t } from '../../i18n';
import { gitHostIcon, templateIcon } from './parts';
import { STEPS, names, sourceWord, type AppDraft, type Source, type StepId } from './draft';

const SOURCE_ICON: Record<Source, Icon> = {
  git: gitHostIcon(),
  url: LinkIcon,
  host: FolderOpenIcon,
  template: TemplateIcon,
  ui: PenIcon,
};

export function AppSummary({ d }: { d: AppDraft }) {
  const { source: s, step, reached, git, host, tpl, text, composeOk, services, place, finalName, missing } = d;
  if (step === 0 && d.choice !== s) {
    const from =
      d.choice === 'image' ? t('apps.fromAnImage') : d.choice === 'import' ? t('apps.importFromAnotherTool') : sourceWord(d.choice);
    return <Summary type="App" name="" rows={[{ key: 'source', label: t('apps.from'), value: from }]} needs={[]} />;
  }
  const at = STEPS[step] as StepId | undefined;
  // a choice still to come is a quiet row that says what it will be and its step, so the summary reads as the plan
  const later = (id: StepId) => (id === at ? t('apps.thisStep') : t('apps.stepN', { n: STEPS.indexOf(id) + 1 }));
  const rows: SummaryRow[] = [{ key: 'source', label: t('apps.from'), value: sourceWord(s), step: 'source', icon: SOURCE_ICON[s] }];
  if ((s === 'git' || s === 'url') && git.repo) {
    rows.push({
      key: 'repo',
      label: t('apps.repository'),
      value: git.gitWhere,
      step: 'what',
      icon: gitHostIcon(git.provider || git.inspected?.provider),
    });
    if (git.inspected) rows.push({ key: 'branch', label: t('apps.branch'), value: git.branch || git.inspected.branch, step: 'what' });
    if (git.file)
      rows.push({ key: 'file', label: t('apps.composeFile'), value: <span className="font-mono">{git.file}</span>, step: 'what' });
  } else if (s === 'git' || s === 'url')
    rows.push({
      key: 'repo',
      label: t('apps.repository'),
      value: s === 'url' ? t('apps.pasteItsAddress') : t('apps.searchForOneOrPaste'),
      icon: SOURCE_ICON[s],
      later: later('what'),
    });
  if (s === 'template' && tpl.chosenTemplate)
    rows.push({
      key: 'template',
      label: t('apps.template'),
      value: tpl.chosenTemplate.name,
      step: 'what',
      icon: templateIcon(tpl.chosenTemplate),
    });
  if (s === 'host')
    rows.push(
      host.folder.trim()
        ? {
            key: 'folder',
            label: t('apps.folder'),
            value: (
              <span className="font-mono">{`${host.folder.trim().replace(/\/+$/, '')}/${host.hostFileList[0] ?? 'compose.yaml'}`}</span>
            ),
            step: 'what',
          }
        : { key: 'folder', label: t('apps.folder'), value: t('apps.nameTheFolderOnThe2'), later: later('what') },
    );
  if (s === 'ui')
    rows.push({
      key: 'file',
      label: t('apps.composeFile'),
      value: t('apps.linesKeptInVigil', { lines: t('count.line', { n: text.split('\n').filter((l) => l.trim()).length }) }),
      step: 'what',
    });
  if (composeOk && services.length)
    rows.push({
      key: 'services',
      label: t('count.service', { n: services.length }),
      value: names(services.map((x) => x.name)),
      step: 'what',
      icon: ContainerIcon,
    });
  const swarm = place.target === 'swarm';
  const where = {
    key: swarm ? 'swarm' : 'server',
    label: swarm ? t('apps.swarm') : t('apps.server'),
    icon: swarm ? TYPE_ICON.Swarm : TYPE_ICON.Server,
  };
  if (reached >= 2 && place.placeName) rows.push({ ...where, value: place.placeName, step: 'where' });
  else
    rows.push({ ...where, value: place.placeName || (swarm ? t('apps.chooseASwarm') : t('apps.chooseAServer2')), later: later('where') });
  const vars = d.environment.plan.length;
  if (reached >= 3 || vars)
    rows.push({
      key: 'env',
      label: t('apps.variables'),
      value: vars
        ? `${t('apps.varsInEnv', { n: vars })}${missing.length ? t('apps.missingcountStillToFill', { missingCount: missing.length }) : ''}`
        : t('apps.noneAskedFor'),
      step: 'env',
      warn: !!d.whys.env,
    });
  else rows.push({ key: 'env', label: t('apps.variables'), value: t('apps.theOnesItsComposeFile'), later: later('env') });
  const review = reached >= 4 ? { step: 'review' } : { later: later('review') };
  rows.push({ key: 'deploy', label: t('apps.onceItIsMade'), value: d.onCreation, icon: RocketIcon, ...review });
  if (d.pushSummary) rows.push({ key: 'push', label: t('apps.githubApp'), value: d.pushSummary, icon: gitHostIcon(), ...review });
  return (
    <Summary
      type="App"
      name={finalName}
      sub={place.placeName ? t('apps.appOnPlacename', { placeName: place.placeName }) : t('apps.aApp')}
      flow={d.flow}
      rows={rows}
      needs={d.needs}
      goStep={d.goStep}
      preview={reached >= 2 && at !== 'review' ? d.preview : undefined}
      previewLabel={swarm ? t('apps.deploysAs') : t('apps.runsAs')}
    />
  );
}
