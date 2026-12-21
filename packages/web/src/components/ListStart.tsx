/**
 * A list with nothing in it yet: the type's scene (components/Scene.tsx), what the type is in headline type, and real ways
 * to start as cards (each its icon on a tile, a line, a chevron); beside them what the type does, as a list in a card.
 * Each way leads into the type's guided flow (`/<plural>/new`, with a hint of where to start in the query: an image,
 * a build, a template, a kind), or into the wizards for apps and servers. A swarm has no flow: its way
 * opens the list's own New dialog (`onNew`).
 */
import { useEffect, useState } from 'react';
import type { ResourceType } from '@vigil/shared';
import { Card } from '@/etro/ui/card';
import {
  BranchIcon,
  ChevronRightIcon,
  LayersIcon,
  LightbulbIcon,
  LinkIcon,
  PencilIcon,
  PlusIcon,
  RocketIcon,
  ServerIcon,
  TemplateIcon,
  TrashIcon,
  WebhookIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../lib/api';
import { useUser } from '../lib/store';
import { A } from '../lib/router';
import { ALERTER_KINDS } from '../lib/alerter-kinds';
import { TYPE_ICON, type Icon } from '../lib/icons';
import { Columns, Section } from './page';
import { Scene, type SceneName } from './Scene';
import { t } from '../i18n';

interface Way {
  icon: Icon;
  title: string;
  line: string;
  href?: string;
}
interface Group {
  title: string;
  ways: Way[];
}
interface Start {
  title: string;
  what: string;
  groups: Group[];
  facts: string[];
}

/** each type's scene (components/Scene.tsx), in place of its icon on an empty list */
const SCENE: Record<ListStartType, SceneName> = {
  App: 'apps',
  Server: 'servers',
  Build: 'builds',
  Workflow: 'workflows',
  Blueprint: 'blueprints',
  NotificationChannel: 'channels',
  Swarm: 'swarms',
};

/** the types whose empty list this draws (a sandbox's is its page's own: pages/sandbox/ListParts.tsx) */
type ListStartType = Exclude<ResourceType, 'Sandbox'>;

/** the GitHub App's repositories (admins only; none when the app is not set up), newest push first */
function useAppRepos(): { repo: string; private: boolean }[] {
  const admin = !!useUser()?.admin;
  const [repos, setRepos] = useState<{ repo: string; private: boolean; pushed_at: number }[]>([]);
  useEffect(() => {
    if (!admin) return;
    let live = true;
    // best-effort: suggestions to start from; without them the start offers the other ways
    void read('ListGithubAppRepos')
      .catch(() => [])
      .then((r) => {
        if (live) setRepos(r ?? []);
      });
    return () => {
      live = false;
    };
  }, [admin]);
  return [...repos].sort((a, b) => (b.pushed_at ?? 0) - (a.pushed_at ?? 0)).slice(0, 6);
}

function startOf(type: ListStartType, appRepos: { repo: string; private: boolean }[]): Start {
  const repoWays = (path: string): Way[] =>
    appRepos.map((r) => ({
      icon: BranchIcon,
      title: r.repo,
      line: r.private ? t('parts.privateThroughTheGithubApp') : t('parts.throughTheGithubApp2'),
      href: `${path}?repo=${encodeURIComponent(r.repo)}`,
    }));
  switch (type) {
    case 'Build':
      return {
        title: t('parts.buildYourFirstImage'),
        what: t('parts.aBuildTurnsADockerfile'),
        groups: [
          {
            title: t('parts.buildFromARepository'),
            ways: [
              {
                icon: BranchIcon,
                title: t('parts.fromGithub'),
                line: t('parts.aRepositoryTheGithubApp'),
                href: '/builds/new?source=github',
              },
              { icon: BranchIcon, title: t('parts.fromAGitAddress'), line: t('parts.anyGitHostWithAn'), href: '/builds/new?source=git' },
            ],
          },
          ...(appRepos.length ? [{ title: t('parts.yourRepositories'), ways: repoWays('/builds/new') }] : []),
        ],
        facts: [t('parts.buildsRunOnAServer'), t('parts.eachBuildTakesTheNext'), t('parts.aPushATagOr')],
      };
    case 'Workflow':
      return {
        title: t('workflow.startTitle'),
        what: t('workflow.startWhat'),
        groups: [
          {
            title: t('parts.startFrom'),
            ways: [
              {
                icon: RocketIcon,
                title: t('parts.deployInOrder'),
                line: t('parts.databasesFirstThenTheApps'),
                href: '/workflows/new?template=deploy-in-order',
              },
              {
                icon: BranchIcon,
                title: t('parts.checkoutAndRun'),
                line: t('parts.checkoutAndRunLine'),
                href: '/workflows/new?template=checkout',
              },
              {
                icon: TrashIcon,
                title: t('parts.nightlyCleanUp'),
                line: t('parts.pruneImagesAndBuildCache'),
                href: '/workflows/new?template=prune',
              },
              {
                icon: WebhookIcon,
                title: t('parts.handleAWebhook'),
                line: t('parts.readTheBodyDecideWhat'),
                href: '/workflows/new?template=webhook',
              },
              { icon: PlusIcon, title: t('parts.blank'), line: t('workflow.startBlankLine'), href: '/workflows/new' },
            ],
          },
        ],
        facts: [t('workflow.startFact1'), t('workflow.startFact2')],
      };
    case 'Blueprint':
      return {
        title: t('parts.declareYourFleetInFiles'),
        what: t('parts.aSyncDeclaresServersApps'),
        groups: [
          {
            title: t('parts.whereTheFilesLive'),
            ways: [
              { icon: BranchIcon, title: t('parts.inARepository'), line: t('parts.syncedOnAPushOr'), href: '/blueprints/new?source=git' },
              { icon: PencilIcon, title: t('parts.writtenHere'), line: t('parts.yamlKeptInVigil'), href: '/blueprints/new?source=ui' },
            ],
          },
        ],
        facts: [t('parts.eachRunShowsWhatWould'), t('parts.exportWritesWhatYouAlready')],
      };
    case 'NotificationChannel':
      return {
        title: t('parts.sendAlertsSomewhere'),
        what: t('parts.anNotificationChannelSendsVigilS'),
        groups: [
          {
            title: t('parts.sendTo'),
            ways: ALERTER_KINDS.map((k) => ({
              icon: TYPE_ICON.NotificationChannel,
              title: k.title,
              line: k.line,
              href: `/alerts/channels/new?kind=${k.value}`,
            })),
          },
        ],
        facts: [t('parts.chooseWhichAlertsItGets'), t('parts.sendATestBeforeYou'), t('parts.maintenanceWindowsHoldItsAlerts')],
      };
    case 'App':
      return {
        title: t('parts.deployYourFirstApp'),
        what: t('parts.aAppIsACompose'),
        groups: [
          {
            title: t('parts.startFrom'),
            ways: [
              { icon: BranchIcon, title: t('parts.aGitRepository'), line: t('parts.itsComposeFileDeployedOn'), href: '/apps/new?from=git' },
              { icon: TemplateIcon, title: t('parts.aTemplate'), line: t('parts.aReadyComposeFileTo'), href: '/apps/new?from=template' },
              { icon: PencilIcon, title: t('parts.aComposeFileWrittenHere'), line: t('parts.pasteOrWriteItIn'), href: '/apps/new?from=ui' },
            ],
          },
        ],
        facts: [t('parts.everyDeployIsKeptWith'), t('parts.itsEnvironmentCanUseYour')],
      };
    case 'Server':
      return {
        title: t('parts.connectYourFirstServer'),
        what: t('parts.aServerIsAHost'),
        // the two ways an agent and Core meet, never one row that repeats the list's own "Connect a server"
        groups: [
          {
            title: t('parts.connect'),
            ways: [
              {
                icon: ServerIcon,
                title: t('parts.theAgentDialsVigil'),
                line: t('parts.oneCommandOnTheHost'),
                href: '/servers/new?mode=outbound',
              },
              {
                icon: LinkIcon,
                title: t('parts.vigilDialsTheAgent'),
                line: t('parts.anAgentListeningOn8461'),
                href: '/servers/new?mode=inbound',
              },
            ],
          },
        ],
        facts: [t('parts.theAgentDialsCoreOr'), t('parts.itsKeyIsPinnedOn')],
      };
    case 'Swarm':
      return {
        title: t('parts.addASwarm'),
        what: t('parts.aSwarmIsADocker'),
        groups: [
          {
            title: t('parts.add'),
            ways: [{ icon: LayersIcon, title: t('parts.pointVigilAtAManager'), line: t('parts.oneOfYourServersThat') }],
          },
        ],
        facts: [t('parts.appsAndDeploymentsCanThen')],
      };
  }
}

/** a way to start: a card that opens the flow (or, with no href, the list's own New dialog) */
function WayCard({ way, onNew, tone }: { way: Way; onNew: (from?: Element) => void; tone: number }) {
  const Glyph = way.icon;
  const body = (
    <>
      <span
        aria-hidden="true"
        className={cn(
          'grid size-10 shrink-0 place-items-center rounded-lg [&_svg]:size-5',
          tone === 0 ? 'bg-mark text-mark-foreground' : tone === 1 ? 'bg-secondary text-foreground' : 'bg-mark-wash text-mark',
        )}
      >
        <Glyph />
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5 text-left">
        <span className="text-ui font-medium break-words text-foreground">{way.title}</span>
        <span className="text-meta text-muted-foreground">{way.line}</span>
      </span>
      <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </>
  );
  return way.href ? (
    <Card interactive className="flex min-w-0 flex-row items-center gap-3 p-4 outline-none" render={<A href={way.href} morph={false} />}>
      {body}
    </Card>
  ) : (
    <Card
      interactive
      className="flex min-w-0 flex-row items-center gap-3 p-4 outline-none"
      render={<button type="button" onClick={(e) => onNew(e.currentTarget)} />}
    >
      {body}
    </Card>
  );
}

export function ListStart({ type, mayCreate, onNew }: { type: ListStartType; mayCreate: boolean; onNew: (from?: Element) => void }) {
  const appRepos = useAppRepos();
  const s = startOf(type, appRepos);
  return (
    <section role="region" aria-label={t('parts.noTolowercaseYet', { type })} data-list-start="" data-page-part="1">
      <Columns
        main={
          <>
            <Card className="min-w-0 gap-4 p-4 sm:p-6">
              <div className="flex flex-wrap items-center gap-3 sm:gap-5">
                <Scene name={SCENE[type]} className="w-28 sm:w-44" />
                <div className="grid min-w-0 flex-1 basis-60 gap-1">
                  <span className="text-meta font-medium text-muted-foreground">{t('parts.noTolowercaseYet', { type })}</span>
                  <h2 className="text-display text-2xl text-foreground">{mayCreate ? s.title : t('parts.nothingGivenToYouYet')}</h2>
                  <p className="text-body text-muted-foreground">
                    {mayCreate ? s.what : t('parts.whatAnAdminAddsTolowercase', { what: s.what, type })}
                  </p>
                </div>
              </div>
            </Card>
            {mayCreate
              ? s.groups.map((g, gi) => (
                  <section key={g.title} aria-label={g.title} className="grid gap-2">
                    <h3 className="text-title font-medium text-foreground">{g.title}</h3>
                    <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(16rem,1fr))]">
                      {g.ways.map((w, i) => (
                        <WayCard key={w.title} way={w} onNew={onNew} tone={(gi + i) % 3} />
                      ))}
                    </div>
                  </section>
                ))
              : null}
          </>
        }
        side={
          <Section title={t('parts.whatVDoes', { type })}>
            <ul className="grid gap-3">
              {s.facts.map((f) => (
                <li key={f} className="flex items-start gap-3 text-ui">
                  <span
                    aria-hidden="true"
                    className="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground [&_svg]:size-3.5"
                  >
                    <LightbulbIcon />
                  </span>
                  <span className="pt-1 text-foreground">{f}</span>
                </li>
              ))}
            </ul>
          </Section>
        }
      />
    </section>
  );
}
