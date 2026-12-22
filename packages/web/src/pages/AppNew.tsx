/**
 * Deploying an app (`/apps/new`), start to finish, on one page of folding steps (the creation flows' kit,
 * components/NewFlow.tsx): where the compose file comes from (GitHub, any git host, a folder already on the server, a
 * template, or written here: choice cards), what it runs and what it asks for, where it runs and what it is called, the
 * variables it needs, and a last look whose button names the outcome. "The new app" stands beside the steps: the app as
 * it will be. The header carries NEW_APP_MORPH (the sidebar's + and the Apps list's "Deploy an app" grow into it). The
 * deploy runs in place of the steps, its log streaming; when it lands, the summary's head grows into the app's page.
 * `?from=image` is one image's form instead (AppNewImage.tsx).
 */
import { RefreshIcon } from '@/etro/ui/icons';
import { Button } from '@/etro/ui/button';
import { NEW_APP_MORPH } from '../lib/paths';
import { useQuery } from '../lib/router';
import { FlowGate, FlowPage, FlowSteps, RunView } from '../components/NewFlow';
import { CrashLogs } from '../components/CrashLogs';
import { t } from '../i18n';
import { useAppDraft } from './app-new/draft';
import { AppSummary } from './app-new/AppSummary';
import { sourceStep } from './app-new/SourceStep';
import { whatStep } from './app-new/WhatStep';
import { whereStep } from './app-new/WhereStep';
import { envStep } from './app-new/EnvStep';
import { reviewStep } from './app-new/ReviewStep';
import { AppNewImage } from './AppNewImage';

export function AppNew() {
  const image = useQuery().get('from') === 'image';
  const page = image
    ? { title: t('apps.deployAnImage'), sub: t('apps.oneServiceFromAnImage') }
    : { title: t('apps.deployAnApp'), sub: t('apps.aComposeFileFromGithub') };
  return (
    <FlowGate type="App" page={{ ...page, morphKey: NEW_APP_MORPH }}>
      {image ? <AppNewImage /> : <AppNewCompose />}
    </FlowGate>
  );
}

function AppNewCompose() {
  const d = useAppDraft();
  const { flow } = d;
  const placeName = d.place.placeName;
  return (
    <FlowPage
      type="App"
      title={t('apps.deployAnApp')}
      sub={t('apps.aComposeFileFromGithub')}
      morphKey={NEW_APP_MORPH}
      phase={flow.phase}
      dirty={d.dirty && !flow.made}
      side={<AppSummary d={d} />}
    >
      {flow.phase === 'form' ? (
        <FlowSteps
          label={t('apps.deployAnApp')}
          steps={[sourceStep(d), whatStep(d), whereStep(d), envStep(d), reviewStep(d)]}
          step={d.step}
          onStep={d.setStep}
          finish={d.deployNow ? t('apps.createAndDeploy') : t('apps.createApp')}
          onFinish={d.finish}
        />
      ) : (
        <RunView
          run={flow}
          type="App"
          doing={
            flow.phase === 'creating'
              ? t('apps.creatingTheApp')
              : t('apps.deployingToPlacename', { placeName: placeName || t('apps.theServer') })
          }
          done={flow.update ? t('apps.deployedOpeningTheApp') : t('apps.madeOpeningTheApp')}
          failed={t('apps.theDeployFailedTheApp')}
          actions={
            flow.phase === 'failed' && flow.made ? (
              <>
                <CrashLogs run={flow.update} />
                <Button variant="outline" onClick={() => void d.finish()}>
                  <RefreshIcon aria-hidden="true" />
                  {t('apps.deployAgain')}
                </Button>
                <Button variant="ghost" onClick={flow.open}>
                  {t('apps.openTheApp')}
                </Button>
              </>
            ) : undefined
          }
        />
      )}
    </FlowPage>
  );
}
