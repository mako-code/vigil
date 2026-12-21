/** The image flow's step 2 (AppNewImage.tsx): the server that runs it. */
import { ServerChoice, type FlowStep } from '../../components/NewFlow';
import { t } from '../../i18n';
import { type ImageDraft } from './draft';

function ServerBody({ d }: { d: ImageDraft }) {
  return (
    <div className="grid gap-2">
      <ServerChoice allowDraft value={d.server} onChange={d.setServer} />
      {d.serverItem?.state === 'Ok' ? (
        <p className="text-meta text-muted-foreground">
          {t('apps.tPublishedThere', { t: t('count.port', { n: (d.taken.value ?? []).length }) })}
        </p>
      ) : null}
    </div>
  );
}

export const serverStep = (d: ImageDraft): FlowStep => ({
  id: 'server',
  title: t('apps.imgWhereItRuns'),
  ask: t('apps.theServerThatRunsThe'),
  done: d.serverItem?.name,
  body: <ServerBody d={d} />,
  why: d.whys.server,
});
