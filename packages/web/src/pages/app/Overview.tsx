/**
 * An app's Overview (AppPage.tsx): what it is at a glance, the work beside what it is, each section drawn only when it
 * has something to say:
 *   main   what is wrong (only when something is, named for it: "Open alerts", "Last deploy failed", "1 service down"),
 *          its services (state, image, ports, load), the latest lines they printed (live, while something runs), how to
 *          reach it (addresses, links, network, volumes)
 *   side   its load (LiveFigures, while something runs), its details and how it deploys ("Change" opens Settings),
 *          which CI jobs may deploy it, its last runs (all of them on the Runs tab)
 * Above both: what waits for approval on it, what it still runs where it was moved from, and an update a vulnerability
 * scan held up.
 */
import { cn } from '@/etro/lib/utils';
import { useState, type MouseEvent, type ReactNode } from 'react';
import { AlertCircleIcon, AlertIcon, CloseIcon, ExternalIcon } from '@/etro/ui/icons';
import { buttonVariants } from '@/etro/ui/button';
import { read } from '../../lib/api';
import { store, useList, type UpdateItem } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { useRead, type Read } from '../../lib/reads';
import { A, setQuery } from '../../lib/router';
import { ago, opWords, tick } from '../../lib/format';
import { dockerAgo } from '../../lib/uptime';
import { hrefOf } from '../../lib/paths';
import { kindName } from '../../lib/kinds';
import { containerCrashed } from '../../lib/crashed';
import { runFailed } from '../../lib/runs';
import { Columns, Facts, Section } from '../../components/page';
import { failedWhy } from '../../components/run';
import { Mono } from '../../components/app-parts';
import { WaitingOn } from '../../components/ApprovalRequests';
import { CiFacts } from '../../components/CiFacts';
import { ChangeLink } from '../../components/AutomateKit';
import { AlertRow, LogTail, portHref, publishedOf, RecentRuns, RowTile, SideRow } from '../../components/SidePanels';
import { LiveFigures, type FigureSample } from '../../components/LiveFigures';
import { appLogSources, type AppServices } from './service-data';
import { WebhookUrls } from '../../components/WebhookUrls';
import { imageWords } from '../../components/AppImage';
import { heldUpOf, ScanHold } from '../../components/ScanHold';
import { OldCopies } from '../../components/OldCopies';
import { afterDeployWords, triggerSentence } from '../../components/DeploySafety';
import { CommitPolling, useCommitPoll } from '../../components/CommitPolling';
import { TagChips } from '../../components/ListCells';
import { serviceHref } from '../ServicePage';
import { ServicesPanel } from './Services';
import { t, tk } from '../../i18n';
import { levelRank } from '../../lib/alerts';

/** a service's state as a code, for a line that says it is not running ("exited", "unhealthy") */
const downCode = (svc: any): string =>
  !svc.container
    ? 'not created'
    : svc.container.health === 'unhealthy'
      ? 'unhealthy'
      : String(svc.container.state || 'stopped').toLowerCase(); // i18n-ignore: codes

const downWords = (svc: any) => {
  const c = downCode(svc);
  return c === 'not created' ? t('apps.notCreated') : tk(`state.${c}`, undefined, c).toLowerCase();
};

/** what happened to a service that should run, in a few plain words ("exited", "never started", "keeps restarting") */
const downPhrase = (svc: any): string => {
  switch (downCode(svc)) {
    case 'not created':
      return t('apps.hasNoContainer');
    case 'unhealthy':
      return t('apps.isUnhealthy');
    case 'exited':
      return t('apps.downExited');
    case 'created':
      return t('apps.downNeverStarted');
    case 'restarting':
      return t('apps.downKeepsRestarting');
    case 'paused':
      return t('apps.isPaused');
    case 'dead':
      return t('apps.isDead');
    default:
      return t('apps.isDownwords', { downWords: downWords(svc) });
  }
};

/** Docker's status in plain words: "Exited (137) 15 seconds ago" → "code 137, stopped by force, 15 seconds ago" */
const statusPhrase = (status: string) => {
  const m = /^Exited \((\d+)\) (.+)$/.exec(status);
  if (!m) return status;
  const why = m[1] === '0' ? t('apps.itFinished') : m[1] === '137' ? t('apps.stoppedByForce') : m[1] === '143' ? t('apps.stoppedWord') : '';
  return [t('apps.exitCode', { code: m[1] }), why, dockerAgo(m[2]!) ?? m[2]].filter(Boolean).join(', ');
};

const textXs = cn(buttonVariants({ variant: 'ghost', size: 'xs' }));

/** an outside link: its address without the scheme, and the mark that says it opens elsewhere */
function OutLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-foreground underline-offset-4 hover:text-mark hover:underline"
    >
      {children}
      <ExternalIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
    </a>
  );
}

export function AppOverview(p: {
  app: any;
  info: any;
  swarmId: string;
  isUi: boolean;
  canExec: boolean;
  canWrite: boolean;
  where?: { id: string; name: string };
  state?: string;
  lastDeploy?: UpdateItem;
  /** its services and their containers (ListAppServices, read by the page: its header counts them too) */
  services: Read<AppServices>;
}) {
  useValue(tick);
  const c = p.app.config ?? {};
  const git = c.source === 'git';
  const rows = p.services.value ?? [];
  const running = p.state === 'Running' || p.state === 'Unhealthy' || p.state === 'Restarting';
  const canLogs = (p.app.permission?.specific ?? []).includes('Logs');
  const sources = appLogSources(rows, p.app.id, !!p.swarmId, { runningOnly: true });
  const ports = rows.flatMap((x) => publishedOf(x.container?.ports, x.service));
  const networks = [...new Set(rows.flatMap((x) => (x.container?.networks ?? []) as string[]))];
  const volumes = [...new Set(rows.flatMap((x) => (x.container?.volumes ?? []) as string[]))];
  const server = useList('Server').find((x) => x.id === c.server_id);
  const host = (server?.info.public_address as string | undefined) || location.hostname;
  // every running container of the app together: CPU added up, memory added up (the services' rows take theirs)
  const [live, setLive] = useState<any[]>([]);
  const load = async (): Promise<FigureSample | null> => {
    const xs = await read('GetAppStats', { app: p.app.id });
    setLive(xs);
    if (!xs.length) return null;
    return xs.reduce<FigureSample>(
      (s, x) => ({
        cpu: s.cpu + x.cpu_perc,
        mem_mb: s.mem_mb + x.mem_used_mb,
        rx: s.rx + x.net_rx_bps,
        tx: s.tx + x.net_tx_bps,
        pids: (s.pids ?? 0) + x.pids,
      }),
      { cpu: 0, mem_mb: 0, rx: 0, tx: 0, pids: 0 },
    );
  };
  const openLogs = (e: MouseEvent) => {
    e.preventDefault();
    setQuery({ tab: 'logs' });
  };
  // ---- what needs a look: open alerts on the app or its server, a failed last deploy, services that should run
  const alerts = useValue(store.alerts)
    .filter((a) => a.target?.id === p.app.id || (!!server && a.target?.id === server.id))
    // an update a scan held up is said by its own card (ScanHold), once
    .filter((a) => !(a.type === 'ImageUpdateBlocked' && a.target?.id === p.app.id))
    .sort((x, y) => levelRank(x.level) - levelRank(y.level) || (y.ts ?? 0) - (x.ts ?? 0));
  // a failed deploy an open alert already says is said once, by the alert; one a scan held up by its own card
  const u = p.lastDeploy;
  const failed =
    u && runFailed(u) && !heldUpOf(u) && !alerts.some((a) => a.type === 'AppDeployFailed' && a.target?.id === p.app.id) ? u : undefined;
  // a run in a list comes without what its steps printed: the reason is in the run itself
  const failedRun = useRead(() => read('GetRun', { id: failed!.id }), failed ? [failed.id] : null);
  // its last deploy failed and left a container that stopped with an error: what it printed says why
  const crashed = canLogs && !!u && runFailed(u) && rows.some((x) => containerCrashed(x.container));
  // the services of an app that is meant to run (not stopped, paused or taken down) that do not run as they should
  const down =
    running && !p.swarmId
      ? rows.filter((x) => !x.ignored && (x.container?.state !== 'running' || x.container?.health === 'unhealthy'))
      : [];
  const trouble = alerts.length + (failed ? 1 : 0) + down.length;
  /** the first section's name says what is wrong, plainly: "Open alerts", "Last deploy failed", "1 service down" */
  const troubleTitle = [
    alerts.length ? t('apps.openAlerts') : '',
    failed ? t('apps.lastDeployFailed') : '',
    down.length ? t('apps.tDown', { t: t('count.service', { n: down.length }) }) : '',
  ]
    .filter(Boolean)
    .map((x, i) => (i ? x.charAt(0).toLowerCase() + x.slice(1) : x))
    .join(', ');

  // where its images stand: Starts, Newer images, then how it pulls, After a deploy
  const i = p.info;
  // Check for new commits: how it stands (its row is drawn only while the repository is checked)
  const poll = useCommitPoll(p.app.id, git, [JSON.stringify(c.deploy_on)]);
  const windows = ((c.auto_update_windows ?? []) as { enabled?: boolean }[]).filter((w) => w.enabled).length;
  const join = (i.services_with_update ?? []).join(', ') || t('apps.aService');
  const newer: { warn?: boolean; words: string } = i.update_held
    ? { warn: true, words: t('apps.notCheckedUpdateHeld', { update_held: i.update_held }) }
    : i.update_available
      ? {
          warn: true,
          // an auto update held for its next window says when that opens
          words: i.update_waits_for_window
            ? i.next_window_at
              ? t('apps.newerImageWaitsForWindowAt', { join, at: ago(i.next_window_at) })
              : t('apps.newerImageWaitsForWindow', { join })
            : t('apps.aNewerImageIsOut', { join }),
        }
      : c.auto_update
        ? {
            words: windows
              ? t('apps.updatedInItsWindows', { n: windows })
              : t('apps.updatedWhenANewerImage', {
                  v: c.auto_update_delay_minutes
                    ? t('apps.afterAutoUpdateDelayMinutes', { auto_update_delay_minutes: c.auto_update_delay_minutes })
                    : '',
                }),
          }
        : c.check_updates
          ? { words: t('apps.upToDateTheRegistry') }
          : { words: t('apps.notLookedForSettingsImage') };
  const checks = (c.checks ?? []).length;
  const links = (c.links ?? []) as string[];

  const details: [ReactNode, ReactNode][] = [
    [t('apps.projectLabel'), <Mono>{p.info.project_name ?? (c.project_name || p.app.name)}</Mono>],
    [
      p.swarmId ? kindName('Swarm') : t('apps.server'),
      p.where ? (
        <A href={hrefOf(p.swarmId ? 'Swarm' : 'Server', p.where.id)} morph={false} className="underline-offset-4 hover:underline">
          {p.where.name}
        </A>
      ) : undefined,
    ],
    [
      t('apps.source'),
      git ? (
        <Mono>{`${c.repo ?? ''}${c.branch ? `@${c.branch}` : ''}`}</Mono>
      ) : c.source === 'image' ? (
        <Mono>{imageWords(c.service)}</Mono>
      ) : p.isUi ? (
        t('apps.writtenHere')
      ) : (
        t('apps.hostFolderRunDirectory', { directory: c.directory })
      ),
    ],
    [
      t('apps.filesLabel'),
      c.source === 'image' ? undefined : (
        <Mono>{p.isUi ? 'compose.yaml' : (c.files ?? []).length ? (c.files as string[]).join(', ') : 'compose.yaml'}</Mono>
      ),
    ],
    [
      t('apps.starts'),
      git
        ? c.webhook_enabled || (c.deploy_on?.poll && !c.deploy_on?.manual)
          ? triggerSentence(c, 'app')
          : t('apps.byHandItsGitHost')
        : c.webhook_enabled && c.deploy_on?.ci && !c.deploy_on?.manual
          ? t('apps.byHandOrOnA', { v: c.push_always_deploys ? t('apps.everyTime') : t('apps.whenSomethingChanged') })
          : t('apps.byHandAScheduleOr'),
    ],
    // Check for new commits: how often, when it last did, Check now (drawn only while it is on)
    [
      t('parts.newCommits'),
      poll.value?.on ? <CommitPolling app={p.app.id} name={p.app.name} poll={poll} canExec={p.canExec} /> : undefined,
    ],
    [t('apps.newerImages'), <span className={newer.warn ? 'text-warning-text' : undefined}>{newer.words}</span>],
    [t('apps.pulls'), c.pull ? t('apps.beforeEveryDeploy') : t('apps.onlyWithPullImagesA')],
    [
      t('apps.afterADeploy'),
      <span className="grid gap-1">
        <span>{`${afterDeployWords(c)} · ${checks ? t('count.check', { n: checks }) : t('apps.noChecksOfItsOwn')}`}</span>
        {/* only while nothing it runs has one: it is what tells Vigil that a slow starter is up */}
        {c.verify_s && rows.some((x) => x.container) && !rows.some((x) => x.container?.health && x.container.health !== 'none') ? (
          <span className="text-meta text-muted-foreground">{t('parts.slowStartNeedsHealthCheck', { s: c.verify_s })}</span>
        ) : null}
      </span>,
    ],
    [t('parts.tags'), p.app.tags?.length ? <TagChips ids={p.app.tags} /> : undefined],
  ];

  const main = (
    <>
      {trouble ? (
        <Section
          title={
            <span className="inline-flex items-baseline gap-2">
              {troubleTitle}
              {alerts.length && trouble > 1 ? <span className="text-muted-foreground tabular-nums">{trouble}</span> : null}
            </span>
          }
          actions={
            alerts.length || crashed ? (
              <>
                {crashed ? (
                  <A href="?tab=logs" onClick={openLogs} morph={false} className={textXs}>
                    {t('parts.openLogs')}
                  </A>
                ) : null}
                {alerts.length ? (
                  <A href="/alerts" morph={false} className={textXs}>
                    {t('apps.allAlerts')}
                  </A>
                ) : null}
              </>
            ) : undefined
          }
          flush
        >
          <div className="divide-y divide-border">
            {alerts.map((a) => (
              <AlertRow
                key={a.id}
                alert={a}
                here={a.target?.id === p.app.id}
                over={a.target?.id === p.app.id ? undefined : t('apps.onItsServer')}
              />
            ))}
            {failed ? (
              // what went wrong in Docker's own last words, then when and who; the row opens the run's log
              <SideRow
                key="last-deploy"
                href={`/activity/${failed.id}`}
                lead={<RowTile icon={CloseIcon} tone="fail" />}
                title={failedWhy(failedRun.value ?? failed)}
                line={[
                  `${opWords(failed.operation)} ${ago(failed.start_ts)}`,
                  failed.operator_name ? t('apps.runByOperatorName', { operator_name: failed.operator_name }) : '',
                  t('apps.itsLogHasTheRest'),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
            ) : null}
            {down.map((svc) => (
              <SideRow
                key={`down:${svc.service}`}
                href={serviceHref(p.app.id, svc.service)}
                lead={
                  downCode(svc) === 'unhealthy' ? <RowTile icon={AlertIcon} tone="warn" /> : <RowTile icon={AlertCircleIcon} tone="fail" />
                }
                title={`${svc.service} ${downPhrase(svc)}`}
                line={svc.container ? statusPhrase(svc.container.status) : t('apps.deployTheAppToMake')}
              />
            ))}
          </div>
        </Section>
      ) : null}

      {/* the load its figures read, while it runs (stopped, a row has none to show) */}
      <ServicesPanel
        app={p.app}
        info={p.info}
        swarmId={p.swarmId}
        canExec={p.canExec}
        short
        live={running ? live : []}
        services={p.swarmId ? undefined : p.services}
      />

      {running && canLogs && sources.length ? (
        <LogTail
          sources={sources}
          lines={8}
          label={t('apps.nameTheLatestLogLines', { name: p.app.name })}
          href="?tab=logs"
          onOpen={openLogs}
        />
      ) : null}

      {/* an app with no container yet reaches nothing: the section is not drawn */}
      {rows.some((x) => x.container) ? (
        <Section title={t('apps.howToReachIt')}>
          <Facts
            rows={(
              [
                [
                  t('parts.addressesN', { n: ports.length }),
                  ports.length ? (
                    <span className="grid gap-1">
                      {ports.map((x) => {
                        const href = portHref(host, x);
                        return (
                          <span key={`${x.public}/${x.type}`} className="flex flex-wrap items-baseline gap-x-2">
                            {href ? (
                              <OutLink href={href}>{href.replace(/^https?:\/\//, '')}</OutLink>
                            ) : (
                              <Mono copy={`${host}:${x.public}`}>{`${host}:${x.public}`}</Mono>
                            )}
                            <span className="text-meta text-muted-foreground">
                              {x.service ? `${x.service}, ` : ''}
                              {t('apps.port')} {x.private}/{x.type}
                            </span>
                          </span>
                        );
                      })}
                    </span>
                  ) : (
                    t('apps.noneItPublishesNoPorts')
                  ),
                ],
                [
                  t('apps.links'),
                  links.length ? (
                    <span className="grid gap-1">
                      {links.map((l) => (
                        <span key={l}>
                          <OutLink href={/^[a-z]+:\/\//i.test(l) ? l : `https://${l}`}>{l.replace(/^https?:\/\//, '')}</OutLink>
                        </span>
                      ))}
                    </span>
                  ) : undefined,
                ],
                [
                  networks.length > 1 ? t('parts.networks') : t('parts.network'),
                  networks.length
                    ? networks
                        .map((n) => (n.endsWith('_default') ? t('apps.nTheAppSOwn', { n }) : t('apps.nSharedWithOthers', { n })))
                        .join(' · ')
                    : undefined,
                ],
                [
                  t('apps.volumes'),
                  volumes.length
                    ? `${volumes.slice(0, 4).join(', ')}${volumes.length > 4 ? ' ' + t('apps.andNMore', { n: volumes.length - 4 }) : ''}`
                    : t('apps.noneNothingIsKeptBetween'),
                ],
              ] as [ReactNode, ReactNode][]
            ).filter(([, v]) => v !== undefined)}
          />
        </Section>
      ) : null}
    </>
  );

  const side = (
    <>
      {/* its load: the one figure row, its containers added up */}
      {running && !p.swarmId ? (
        <LiveFigures
          label={p.app.name}
          chart={40}
          active={running}
          read={load}
          memLine={live.length ? t('apps.containersTogether', { n: live.length }) : undefined}
        />
      ) : null}
      {/* what it is and how it deploys, each fact beside its label; "Change" opens its settings */}
      <Section title={t('apps.details')} actions={<ChangeLink />}>
        <Facts rows={details.filter(([, v]) => v !== undefined)} />
        {git && c.webhook_enabled ? (
          <div className="mt-4">
            <WebhookUrls type="App" id={p.app.id} refresh={[c.webhook_secret, JSON.stringify(c.deploy_on)]} />
          </div>
        ) : null}
      </Section>
      {/* which CI jobs may deploy it with their own identity (CI trust rules that name it); not drawn when none does */}
      <CiFacts app={p.app.id} />
      <RecentRuns type="App" id={p.app.id} rows={4} all={`/apps/${p.app.id}?tab=deploys`} />
    </>
  );

  return (
    <div className="grid gap-5">
      {/* approvals: what waits on this app, before anything else */}
      <WaitingOn type="App" id={p.app.id} />
      <OldCopies id={p.app.id} name={p.app.name} copies={p.info.left_on} />
      <ScanHold type="App" id={p.app.id} name={p.app.name} canWrite={p.canWrite} />
      <Columns main={main} side={side} />
    </div>
  );
}
