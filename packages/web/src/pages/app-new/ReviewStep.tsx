/** The compose flow's step 5 (AppNew.tsx): what happens next, and whether it deploys now. */
import { RocketIcon, SlidersIcon, UndoIcon } from '@/etro/ui/icons';
import { Switch } from '@/etro/ui/switch';
import { Notice } from '../../components/Notice';
import { TYPE_ICON } from '../../lib/icons';
import { type FlowStep } from '../../components/NewFlow';
import { t } from '../../i18n';
import { Lines, type Line } from './parts';
import { EnvironmentReview } from './Environment';
import { type AppDraft } from './draft';

/** whether it deploys as it is made: the last step's choice, which names its button */
export function DeployNow({
  on,
  onChange,
  offline,
}: {
  offline?: { id: string; name: string };
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="grid gap-3">
      {offline ? (
        <Notice tone="warn">
          {t('apps.offlineReview', { name: offline.name })}{' '}
          <a
            className="inline-block underline underline-offset-2"
            href={`/servers/${offline.id}?tab=settings`}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('apps.checkServer')}
          </a>
        </Notice>
      ) : null}
      <label className="flex items-start gap-3">
        <Switch
          readOnly={!!offline}
          aria-disabled={!!offline}
          checked={on}
          onCheckedChange={onChange}
          className="mt-0.5 aria-disabled:opacity-50"
        />
        <span className="grid gap-0.5">
          <span className="text-ui font-medium">{t('apps.deployNow')}</span>
          {!offline ? <span className="text-meta text-muted-foreground">{t('apps.runDockerComposeUpAs')}</span> : null}
        </span>
      </label>
    </div>
  );
}

function ReviewBody({ d }: { d: AppDraft }) {
  const { source, git, place, finalName, deployNow, setDeployNow, preview } = d;
  const lines: Line[] = [
    {
      key: 'make',
      icon: TYPE_ICON.App,
      tone: 'mark',
      headline: t('apps.vigilMakesTheAppFinalname', { finalName }),
      line: t('apps.onPlacenameFromTolowercaseV', {
        placeName: place.placeName || t('apps.theServer'),
        source,
        v:
          source === 'git' || source === 'url'
            ? ' ' +
              t('apps.gitwhereAtBranch', {
                gitWhere: git.gitWhere,
                branch: git.branch || git.inspected?.branch || t('apps.itsDefaultBranch'),
              })
            : '',
      }),
    },
  ];
  if (d.environment.plan.length)
    lines.push({ key: 'env', icon: SlidersIcon, headline: t('apps.environment'), line: <EnvironmentReview plan={d.environment.plan} /> });
  if (deployNow)
    lines.push(
      {
        key: 'deploy',
        icon: RocketIcon,
        headline: place.target === 'swarm' ? t('apps.deploysItToTheSwarm') : t('apps.deploysIt'),
        line: t('apps.previewYouWatchItsLog', { preview }),
      },
      { key: 'back', icon: UndoIcon, headline: t('apps.goesBackIfItDoes'), line: t('apps.aDeployThatFailsReturns') },
    );
  return (
    <div className="grid gap-5">
      <Lines label={t('apps.whatHappensNext')} lines={lines} />
      <DeployNow offline={place.offline} on={deployNow} onChange={setDeployNow} />
      {d.pushBranch ? (
        <label className="flex items-start gap-3">
          <Switch checked={d.deployOnPush} onCheckedChange={d.setDeployOnPush} className="mt-0.5" />
          <span className="grid min-w-0 gap-0.5 [overflow-wrap:anywhere]">
            <span className="text-ui font-medium">{t('apps.pushEnabled', { branch: d.pushBranch })}</span>
            <span className="text-meta text-muted-foreground">{t('apps.pushIndependent')}</span>
          </span>
        </label>
      ) : null}
    </div>
  );
}

export const reviewStep = (d: AppDraft): FlowStep => ({
  id: 'review',
  title: t('apps.review'),
  ask: t('apps.nothingIsMadeUntilYou'),
  done: [d.onCreation, d.pushSummary].filter(Boolean).join(' · '),
  body: <ReviewBody d={d} />,
});
