/** An app's Runs tab (AppPage.tsx, `?tab=deploys`): how its deploys go, every run, the deploys it can go back to. */
import { useMemo } from 'react';
import { CheckCircleIcon, HistoryIcon } from '@/etro/ui/icons';
import { Badge } from '@/etro/ui/badge';
import { refLine } from '@vigil/shared';
import { read } from '../../lib/api';
import type { UpdateItem } from '../../lib/store';
import type { TargetRuns } from '../../lib/target-runs';
import type { FullResource } from '../../lib/resource';
import { useRead } from '../../lib/reads';
import { dateTime, short } from '../../lib/format';
import { ExecButton } from '../../components/run';
import { Section } from '../../components/page';
import { Mono } from '../../components/app-parts';
import { FaultNotice } from '../../components/FaultNotice';
import { RunBrowser } from '../../components/RunBrowser';
import { RunBars, runFacts } from '../../components/SidePanels';
import { releaseDiffers, releaseImages } from './release';
import { t } from '../../i18n';

/**
 * How its deploys go, as one section: the last twenty as bars (each as tall as it took, red where it failed; a press
 * opens its run) under a line of words ("12 deploys, 1 failed, usually 14 s"). Drawn from the third deploy: two are
 * said by the list of runs under it.
 */
function DeploysGo({ deploys, name }: { deploys: UpdateItem[]; name: string }) {
  if (deploys.length < 3) return null;
  return (
    <Section title={t('parts.howItsDeploysGo')} description={runFacts(deploys).replace(/\brun(s?)\b/, 'deploy$1')}>
      <RunBars runs={deploys} label={t('parts.theLastDeploysOfName', { name })} count={20} />
    </Section>
  );
}

/** the states an app is up in: its newest deploy is what runs */
const UP = new Set(['Running', 'Unhealthy', 'Restarting']);

export function Deploys(p: { app: FullResource<'App'>; state?: string; history: TargetRuns; canWrite: boolean }) {
  const { runs } = p.history;
  const history = useRead(() => read('ListAppDeployHistory', { app: p.app.id }), [p.app.id, p.app.info.last_deployed_at], { fallback: [] });
  const deploys = useMemo(() => runs.filter((u) => /^Deploy(App|AppIfChanged)$/.test(u.operation)), [runs]);
  const rows = history.value ?? [];
  // written in Vigil there is no commit to tell two deploys apart: their images do, and how their file stands to now's
  const written = p.app.config.source === 'vigil' || p.app.config.source === 'image';
  return (
    <div className="grid gap-5">
      <DeploysGo deploys={deploys} name={p.app.name} />
      {/* every run on the app, the ones Core keeps as well as the live ones */}
      <RunBrowser
        history={p.history}
        strip={/App$/}
        title={t('apps.everyRun')}
        empty={t('apps.nothingHasRunOnThis')}
        canWrite={p.canWrite}
      />
      <Section
        title={
          <span className="inline-flex items-baseline gap-2">
            {t('apps.deploysYouCanGoBack')}
            {rows.length ? <span className="text-muted-foreground tabular-nums">{rows.length}</span> : null}
          </span>
        }
        flush
      >
        {history.fault ? (
          <div className="p-3">
            <FaultNotice of={history} />
          </div>
        ) : rows.length ? (
          <ul className="divide-y divide-border">
            {rows.map((h, i) => (
              <li key={h.id} className="flex min-w-0 items-center gap-3 px-5 py-2.5 text-ui">
                {i === 0 ? (
                  <CheckCircleIcon aria-hidden="true" className="size-4 shrink-0 text-foreground" />
                ) : (
                  <HistoryIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                )}
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="flex flex-wrap items-center gap-2 text-foreground">
                    {dateTime(h.ts)}
                    {/* what runs now, or ran last, is said beside its date (never at the far end of a wide row) */}
                    {i === 0 ? (
                      <Badge variant="outline">{UP.has(p.state ?? '') ? t('apps.runningNow') : t('apps.lastDeployed')}</Badge>
                    ) : null}
                  </span>
                  <span className="min-w-0 text-meta break-words text-muted-foreground">
                    {h.author && h.author !== h.operator
                      ? t('apps.operatorSavedByAuthor', { operator: h.operator, author: h.author })
                      : h.operator}
                    {h.commit || h.ref ? (
                      <>
                        {' · '}
                        <Mono copy={h.commit}>{h.ref ? refLine(h.ref, h.commit) : short(h.commit)}</Mono>
                      </>
                    ) : null}
                    {h.message ? ` · ${h.message}` : written ? '' : ` · ${t('count.service', { n: (h.services ?? []).length })}`}
                    {written && i > 0 ? ` · ${t('apps.releaseAgainstNow', { how: releaseDiffers(h, rows[0]!) })}` : ''}
                  </span>
                  {written ? (
                    <span className="flex min-w-0 flex-wrap gap-x-3 text-meta text-muted-foreground">
                      {releaseImages(h).map((image) => (
                        <Mono key={image}>{image}</Mono>
                      ))}
                    </span>
                  ) : null}
                </span>
                {i > 0 ? (
                  <ExecButton
                    name="RollbackApp"
                    params={{ app: p.app.id, history_id: h.id }}
                    label={t('apps.rollBack')}
                    size="xs"
                    variant="ghost"
                  />
                ) : null}
              </li>
            ))}
          </ul>
        ) : history.value === undefined ? null : (
          <p className="px-5 py-3 text-ui text-muted-foreground">{t('apps.eachSuccessfulDeployIsKept')}</p>
        )}
      </Section>
    </div>
  );
}
