/**
 * A build at a glance: the work in the main column, what it is beside it, the most relevant first.
 *
 *   Problems        only when something is wrong: its open alerts, a last build that failed (unless an alert says so)
 *   Not built yet   never built: one card says so and offers the first build (no empty versions, nowhere it runs yet)
 *   Versions        its last five versions: when, size, how long, commit, who, where each runs; All versions
 *   The last build  the newest build and its lines (what docker build printed is the point); All runs
 *   How it builds   where it runs, the image, its tags, the next version, where it is pushed, what starts a build; Change
 *   Where it runs   the apps that run its image (none: said in the heading, with Deploy it)
 *
 * Its Dockerfile, context and arguments are the Dockerfile tab's, its runs the Runs tab's: each said once.
 */
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { HammerIcon, RocketIcon, TagIcon } from '@/etro/ui/icons';
import { mayCreate, useList, type UpdateItem } from '../../lib/store';
import { A } from '../../lib/router';
import { hrefOf } from '../../lib/paths';
import { useValue } from '../../lib/signal';
import { ago, bytes, dateTime, duration, short, tick } from '../../lib/format';
import { runSaid } from '../../lib/runs';
import { TYPE_ICON } from '../../lib/icons';
import { Columns, Facts, Section } from '../../components/page';
import { ExecButton } from '../../components/run';
import { Empty, Mono } from '../../components/app-parts';
import { ChangeLink, MovingRows, NameState, Problems, TabLink } from '../../components/AutomateKit';
import { RowTile } from '../../components/SidePanels';
import { RunMark, UpdateLog } from '../../components/RunBrowser';
import { triggerSentence } from '../../components/DeploySafety';
import { runsOnWords } from '../../components/RunsOn';
import { deploymentsOf, runningOn, useVersions, verText, type Build, type BuildVersion, type Source } from './model';
import { t } from '../../i18n';

/** a card that is its head alone: no rule under the head */
export const EMPTY = '[&>[data-slot=card-header]]:border-b-0';

/** a card's title with its quiet facts beside it */
function Titled({ title, facts }: { title: string; facts?: string }) {
  return (
    <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2">
      {title}
      {facts ? <span className="text-ui font-normal text-muted-foreground">{facts}</span> : null}
    </span>
  );
}

/**
 * what an app of this build runs: its deployed version, and whether it follows the latest or is pinned when its row
 * says so (an app's row carries no build version today: then only what it runs)
 */
function appLine(i: { deployed_version?: string; build_version?: string }) {
  const how = i.build_version === 'latest' ? 'latest' : i.build_version ? 'pinned' : '';
  if (i.deployed_version)
    return how
      ? t('build.runsDeployedVersionV', {
          deployed_version: i.deployed_version,
          v: how === 'latest' ? t('build.followsTheLatest') : t('build.pinnedToBuildVersion2', { build_version: i.build_version }),
        })
      : t('build.runsDeployedVersion', { deployed_version: i.deployed_version });
  return how === 'latest'
    ? t('build.followsTheLatestVersion')
    : how
      ? t('build.pinnedToBuildVersion', { build_version: i.build_version })
      : '';
}

/** a version's line: when, size, how long it took, its commit, who */
const versionLine = (v: BuildVersion) =>
  [
    ago(v.ts),
    v.size ? bytes(v.size) : '',
    v.duration_ms ? t('build.tookDuration2', { duration: duration(v.duration_ms) }) : '',
    v.commit_hash ? short(v.commit_hash, 7) : '',
    v.operator ?? '',
  ]
    .filter(Boolean)
    .join(' · ');

/** "latest" on the newest version, "runs in web" for each app running it */
export function VersionBadges({ latest, running }: { latest: boolean; running: string[] }) {
  return (
    <>
      {latest ? <Badge variant="info">{t('build.latest')}</Badge> : null}
      {running.map((n) => (
        <Badge key={n} variant="outline">
          {t('build.runsOnN', { n })}
        </Badge>
      ))}
    </>
  );
}

/** the build's own button: Build (hidden for someone who may not run it) */
export const BuildButton = ({ id, variant }: { id: string; variant?: 'default' | 'outline' }) => (
  <ExecButton name="RunBuild" params={{ build: id }} label={t('build.build')} variant={variant} icon={<HammerIcon aria-hidden="true" />} />
);

export function Overview({ b, source, runs, onTab }: { b: Build; source: Source; runs: UpdateItem[]; onTab: (tab: string) => void }) {
  useValue(tick);
  const c = b.config;
  const where = runsOnWords(c);
  const done = runs.filter((u) => u.status === 'Complete').length;
  const versions = useVersions(b.id, done, 5);
  const list = versions.value ?? [];
  const apps = deploymentsOf(useList('App'), b.id);
  // the image's name and the registries are the list's row's (Core works them out for it)
  const row = useList('Build').find((x) => x.id === b.id)?.info;
  const next = c.bump_version
    ? t('build.majorMinorNCountsUp', { major: c.version.major, minor: c.version.minor, n: c.version.patch + 1 })
    : t('build.vertextSetByHand', { verText: verText(c.version) });
  const tags = [
    c.tag_latest && 'latest',
    c.tag_version !== false && t('build.theVersion'),
    c.tag_commit && t('build.theCommit'),
    c.image_tag,
  ].filter(Boolean);
  const registries: string[] = row?.registries ?? [];
  const whereLink = where.href ? (
    <A href={where.href} morph={false} className="underline underline-offset-4 hover:text-mark">
      {where.label}
    </A>
  ) : (
    where.label
  );
  const never = !runs.length && !versions.loading && !versions.fault && !list.length;
  const last = runs[0];

  const main = (
    <>
      <Problems ids={[b.id]} last={runs.find((u) => u.status === 'Complete')} alert="BuildFailed" what={t('parts.theLastBuild')} />
      {never ? (
        <Empty
          icon={TagIcon}
          title={t('build.notBuiltYet2')}
          line={t('build.buildMakesItsFirstVersion', { name: where.label, button: t('build.build') })}
          action={<BuildButton id={b.id} />}
          className="rounded-xl border border-border bg-card"
        />
      ) : (
        <Section
          title={
            <Titled
              title={t('build.versions')}
              facts={
                list.length
                  ? t('build.theLastTNewestFirst', { t: t('count.version', { n: list.length }) })
                  : versions.loading
                    ? undefined
                    : t('build.noneYetEachBuildThat')
              }
            />
          }
          actions={
            list.length ? (
              <TabLink tab="versions" onTab={onTab}>
                {t('build.allVersions')}
              </TabLink>
            ) : undefined
          }
          flush
        >
          {list.length ? (
            <MovingRows className="py-1">
              {list.map((v, i) => {
                const running = runningOn(apps, v.version);
                return (
                  <A
                    key={verText(v.version)}
                    href={`/activity/${v.run_id}`}
                    morph={false}
                    className="flex min-w-0 items-start gap-3 px-4 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring"
                  >
                    <RowTile icon={running.length ? RocketIcon : TagIcon} />
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <b className="font-medium text-foreground tabular-nums">{verText(v.version)}</b>
                        <VersionBadges latest={i === 0} running={running} />
                      </span>
                      <span className="truncate text-meta text-muted-foreground" title={dateTime(v.ts)}>
                        {versionLine(v)}
                      </span>
                    </span>
                  </A>
                );
              })}
            </MovingRows>
          ) : null}
        </Section>
      )}
      {last ? (
        <Section
          title={
            <Titled
              title={last.version ? t('build.theLastBuildVer', { ver: verText(last.version) }) : t('build.theLastBuild')}
              facts={
                last.status !== 'Complete'
                  ? t('build.runningNow')
                  : [
                      `${ago(last.start_ts)}, ${runSaid(last)}`,
                      last.end_ts ? t('build.tookDuration', { duration: duration(last.end_ts - last.start_ts) }) : '',
                    ]
                      .filter(Boolean)
                      .join(' ')
              }
            />
          }
          actions={
            <>
              <RunMark u={last} />
              <TabLink tab="runs" onTab={onTab}>
                {t('build.allRuns')}
              </TabLink>
            </>
          }
        >
          <UpdateLog id={last.id} initial={last} />
        </Section>
      ) : null}
    </>
  );

  const AppIcon = TYPE_ICON.App;
  const side = (
    <>
      <Section title={t('build.howItBuilds')} actions={<ChangeLink tab="settings" onTab={onTab} />}>
        <Facts
          rows={[
            [t('build.runsOn'), whereLink],
            [t('build.image'), row?.image ? <Mono copy={row.image}>{row.image}</Mono> : '—'],
            [t('build.tagged'), tags.length ? tags.join(', ') : t('build.onlyTheImageName')],
            [t('build.nextVersion'), next],
            [t('build.pushedTo'), registries.length ? registries.join(', ') : t('build.keptWhereItBuilt')],
            [
              t('build.starts'),
              source === 'git'
                ? c.webhook_enabled
                  ? triggerSentence(c as never, 'build')
                  : t('build.byHandItsGitHost')
                : t('build.byHandAScheduleOr'),
            ],
          ]}
        />
      </Section>
      {apps.length || b.info.last_built_at ? (
        <Section
          title={
            <Titled
              title={t('build.whereItRuns')}
              facts={apps.length ? t('count.app', { n: apps.length }) : t('build.noDeploymentRunsItsImage')}
            />
          }
          actions={
            !apps.length && mayCreate('App') ? (
              <Button
                variant="ghost"
                size="xs"
                render={<A href={`/apps/new?from=image&build=${encodeURIComponent(b.id)}`} />}
                nativeButton={false}
              >
                <RocketIcon aria-hidden="true" />
                {t('build.deployIt')}
              </Button>
            ) : undefined
          }
          flush
          className={apps.length ? undefined : EMPTY}
        >
          {apps.length ? (
            <MovingRows className="py-1">
              {apps.map((d) => (
                <A
                  key={d.id}
                  href={hrefOf('App', d.id)}
                  data-morph-key={d.id}
                  className="flex min-w-0 items-start gap-3 px-4 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring"
                >
                  <RowTile icon={AppIcon} />
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <NameState name={d.name} state={d.state} type="App" />
                    {appLine(d.info) ? <span className="text-meta text-muted-foreground">{appLine(d.info)}</span> : null}
                  </span>
                </A>
              ))}
            </MovingRows>
          ) : null}
        </Section>
      ) : null}
    </>
  );

  return <Columns main={main} side={side} />;
}
