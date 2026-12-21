/** The compose flow's step 4 (AppNew.tsx): the variables its compose file reads, a taken host port with a free one. */
import { Button } from '@/etro/ui/button';
import { EnvironmentEditor } from './Environment';
import { type FlowStep } from '../../components/NewFlow';
import { t } from '../../i18n';
import { type AppDraft } from './draft';

function EnvBody({ d }: { d: AppDraft }) {
  const { portIssues, takeFree } = d;
  return (
    <div className="grid gap-3">
      <EnvironmentEditor data={d.environment} />
      {portIssues.map((x) => (
        <p key={x.name} role="alert" className="flex flex-wrap items-center gap-x-2 text-ui text-warning-text">
          {t('apps.portTaken', { name: x.name, port: x.port, place: d.place.placeName, by: x.by })}
          <Button variant="ghost" size="xs" onClick={() => takeFree(x.name, x.suggest)}>
            {t('apps.useSuggest', { suggest: x.suggest })}
          </Button>
        </p>
      ))}
    </div>
  );
}

export const envStep = (d: AppDraft): FlowStep => ({
  id: 'env',
  title: t('apps.environment'),
  ask: d.summary?.variables.length
    ? t('apps.thisAppReadsVariablescountOther', { variablesCount: d.summary.variables.length })
    : t('apps.variablesWrittenToEnvBeside'),
  done: t('count.variable', { n: d.environment.plan.length }),
  body: <EnvBody d={d} />,
  why: d.whys.env,
  whyShown: d.environment.invalid,
});
