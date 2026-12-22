/**
 * Deploy an app › From an image (`/apps/new?from=image`, drawn by AppNew.tsx): an image app, whose one service is this
 * form and whose compose file Vigil writes from it. What it runs (an image from a registry with its tag and a registry
 * account, a quick pick of a popular one, or one of your builds at a version) and its name, where (a server), and the
 * container's settings, each with a default that works (ports checked against what the server already publishes,
 * variables with Vigil's own and secrets, volumes, restart policy, network, command), then whether it deploys now. The
 * same folding steps as the compose flow; "The new app" builds beside them. The last step's button makes it in one call
 * with the whole config, runs DeployApp when it deploys now, and follows the run into the app's page.
 */
import { RefreshIcon, RocketIcon } from '@/etro/ui/icons';
import { Button } from '@/etro/ui/button';
import { slugify } from '@vigil/shared';
import { NEW_APP_MORPH } from '../lib/paths';
import { TYPE_ICON } from '../lib/icons';
import { FlowPage, FlowSteps, RunView, Summary, type SummaryRow } from '../components/NewFlow';
import { CrashLogs } from '../components/CrashLogs';
import { t } from '../i18n';
import { LATEST, restartWord, useImageDraft, type ImageDraft } from './app-new-image/draft';
import { EnvironmentReview } from './app-new/Environment';
import { sourceStep } from './app-new-image/SourceStep';
import { serverStep } from './app-new-image/ServerStep';
import { containerStep } from './app-new-image/ContainerStep';

export function AppNewImage() {
  const d = useImageDraft();
  const { flow, serverName } = d;
  return (
    <FlowPage
      type="App"
      title={t('apps.deployAnImage')}
      sub={t('apps.oneServiceFromAnImage')}
      morphKey={NEW_APP_MORPH}
      phase={flow.phase}
      dirty={d.dirty && !flow.made}
      side={<ImageSummary d={d} />}
    >
      {flow.phase === 'form' ? (
        <FlowSteps
          label={t('apps.deployAnImage')}
          steps={[sourceStep(d), serverStep(d), containerStep(d)]}
          step={d.step}
          onStep={d.setStep}
          finish={d.deployNow ? t('apps.createAndDeploy') : t('apps.createApp')}
          onFinish={d.finish}
        />
      ) : (
        <RunView
          run={flow}
          type="App"
          doing={flow.phase === 'creating' ? t('apps.creatingTheApp') : t('apps.deployingToServername', { serverName })}
          done={flow.update ? t('apps.deployedOpeningIt') : t('apps.madeOpeningTheApp')}
          failed={t('apps.theDeployFailedNameWas', { name: flow.made?.name })}
          actions={
            flow.phase === 'failed' && flow.made ? (
              <>
                <CrashLogs run={flow.update} />
                <Button variant="outline" onClick={() => void d.finish()}>
                  <RefreshIcon aria-hidden="true" />
                  {t('apps.deployAgain')}
                </Button>
                <Button variant="ghost" onClick={flow.open}>
                  {t('apps.openName', { name: flow.made.name })}
                </Button>
              </>
            ) : undefined
          }
        />
      )}
    </FlowPage>
  );
}

/** "The new app" beside the steps: its rows and what is still needed. */
function ImageSummary({ d }: { d: ImageDraft }) {
  const { src, image, regAccount, buildItem, version, imageRef, serverItem, serverName, domain, name, restart, network, command } = d;
  const rows: SummaryRow[] = [];
  if (src === 'image' ? image.trim() : buildItem)
    rows.push({
      key: 'image',
      label: src === 'build' ? t('apps.build') : t('apps.image'),
      step: 'source',
      icon: src === 'build' ? TYPE_ICON.Build : undefined,
      value: (
        <span className="font-mono wrap-anywhere">
          {src === 'build' ? `${buildItem!.name} · ${version === LATEST ? 'latest' : version}` : imageRef}
        </span>
      ),
    });
  if (src === 'image' && regAccount)
    rows.push({
      key: 'account',
      label: t('apps.pulledAs'),
      step: 'source',
      value: t('apps.accountOnDomain', { account: regAccount, domain }),
    });
  if (serverItem) rows.push({ key: 'server', label: t('apps.server'), step: 'server', icon: TYPE_ICON.Server, value: serverItem.name });
  rows.push({
    key: 'ports',
    label: t('apps.ports'),
    step: 'container',
    value: d.portWords.length ? (
      <>
        <span className="font-mono">{d.portWords.join(', ')}</span>
        {d.publicPorts.length ? ' ' + t('apps.publicportscountPublic', { publicPortsCount: d.publicPorts.length }) : ''}
      </>
    ) : network === 'host' ? (
      t('apps.theHostSOwn')
    ) : (
      t('apps.nonePublished')
    ),
  });
  // what it has, not what it lacks: a row of "None" says nothing the command under them does not
  const vars = d.environment.plan.length;
  if (vars)
    rows.push({
      key: 'env',
      label: t('apps.variables'),
      step: 'container',
      value: <EnvironmentReview plan={d.environment.plan} />,
    });
  if (d.volLines.length)
    rows.push({
      key: 'volumes',
      label: t('apps.volumes'),
      step: 'container',
      value: <span className="font-mono">{d.volLines.map((l) => l.replace(':', ' → ')).join(', ')}</span>,
    });
  rows.push({ key: 'restart', label: t('apps.restart'), step: 'container', value: restartWord(restart) });
  rows.push({ key: 'network', label: t('apps.network'), step: 'container', value: network || t('apps.theAppsOwnNetwork') });
  if (command.trim())
    rows.push({ key: 'command', label: t('apps.command'), step: 'container', value: <span className="font-mono">{command.trim()}</span> });
  rows.push({
    key: 'deploy',
    label: t('apps.onceItIsMade'),
    step: 'container',
    icon: RocketIcon,
    value: d.deployNow ? t('apps.deploysToPlacename', { placeName: serverName }) : t('apps.waitsForYouToDeploy'),
  });
  return (
    <Summary
      type="App"
      name={name.final}
      sub={serverItem ? t('apps.onName', { name: serverItem.name }) : t('apps.imgChooseAServer')}
      flow={d.flow}
      rows={rows}
      needs={d.needs}
      goStep={d.goStep}
      preview={t('apps.dockerComposePSlugifyF', { slugify: slugify(name.final || 'app'), fileArg: 'compose.yaml' })}
      previewLabel={t('apps.runsAs')}
      body={
        (src === 'image' ? image.trim() : buildItem) ? (
          <p className="text-meta text-pretty wrap-anywhere text-muted-foreground">
            {t('apps.imgCreateLine', { image: imageRef, server: serverName, name: name.final })}
          </p>
        ) : undefined
      }
    />
  );
}
