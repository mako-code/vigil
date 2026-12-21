/** Getting started has two milestones. Import, integrations and extra servers are optional. */
import { useState } from 'react';
import { SetupChecklist } from '@/etro/ui/setup-checklist';
import { Button } from '@/etro/ui/button';
import { BellIcon, BranchIcon, ChevronRightIcon, InputIcon, ServerIcon, UsersIcon } from '@/etro/ui/icons';
import { Section } from '../../components/page';
import { read } from '../../lib/api';
import type { Icon } from '../../lib/icons';
import { useRead } from '../../lib/reads';
import { A, go } from '../../lib/router';
import { useValue } from '../../lib/signal';
import { mayCreate, store, useUser } from '../../lib/store';
import { t } from '../../i18n';
import { dockerOff, mayAttach } from '../../lib/destinations';

interface Suggestion {
  icon: Icon;
  title: string;
  line: string;
  href: string;
}

const HIDE_KEY = 'vigil:setup-hidden';
const isHidden = () => {
  try {
    return localStorage.getItem(HIDE_KEY) === '1';
  } catch {
    return false;
  }
};
const github = (a: { domain: string }) => /(^|\.)github\.com$/i.test(a.domain);

export function useSetup(mayDeploy: boolean) {
  const user = useUser();
  const admin = !!(user?.admin || user?.super_admin);
  const lists = useValue(store.lists);
  const loaded = useValue(store.loaded);
  const [hidden, setHidden] = useState(isHidden);
  const suggest = admin && !hidden;
  const git = useRead(() => read('ListGitAccounts'), suggest ? [] : null);
  const users = useRead(() => read('ListUsers'), suggest ? [] : null);
  // the GitHub App, asked only when no GitHub token is set up: installed counts as connected, and its settings page is
  // where it is done; configured and installed are Core's own (no call to GitHub on a dashboard visit)
  const askApp = suggest && git.value !== undefined && !git.value.some(github);
  const app = useRead(() => read('GetGithubApp', { ask_github: false }), askApp ? [] : null, {
    notFoundIsEmpty: true,
  });

  const apps = lists.App.filter((r) => !r.template);
  const deployed = apps.some((r) => !!r.info.last_deployed_at);
  const servers = lists.Server.filter((r) => !r.template);
  const usable = servers.filter((r) => mayAttach(r) && !dockerOff(r) && r.state === 'Ok');
  const readyHost = !!usable.length || lists.Swarm.some((r) => !r.template && mayAttach(r) && !!r.info.manager_server_id);
  const connectFirst = loaded && !readyHost;
  const reconnect = connectFirst && servers.find((r) => mayAttach(r) && !dockerOff(r) && r.state !== 'Disabled');
  const connection = reconnect
    ? {
        href: `/servers/${reconnect.id}?tab=settings`,
        label: t('dashboard.checkConnection'),
        line: t('dashboard.checkAgent', { name: reconnect.name }),
      }
    : {
        href: '/servers/new',
        label: servers.length ? t('dashboard.connectAServer') : t('dashboard.firstServer'),
        line: t('dashboard.runTheAgentOnA'),
      };
  const steps = [];
  if (!deployed && mayCreate('Server'))
    steps.push({
      id: 'server',
      title: connection.label,
      description: readyHost && usable.length ? t('dashboard.tConnected', { n: usable.length }) : connection.line,
      done: readyHost,
      action: { label: connection.label, onAction: () => go(connection.href) },
    });
  const draft = apps.length === 1 && admin ? apps[0] : undefined;
  if (!deployed && mayDeploy)
    steps.push({
      id: 'app',
      title: t('dashboard.deployYourFirstApp'),
      description: connectFirst
        ? t('dashboard.draftHelp')
        : draft
          ? t('dashboard.resumeDraft', { name: draft.name })
          : t('dashboard.aComposeFileFromA'),
      done: false,
      action: {
        label: draft ? t('dashboard.openDraft') : connectFirst ? t('dashboard.draftApp') : t('dashboard.deployAnApp'),
        onAction: () => go(draft ? `/apps/${draft.id}` : '/apps/new'),
      },
    });
  const left = steps.filter((s) => !s.done).length;
  const suggestions: Suggestion[] = [];
  if (suggest) {
    if (!apps.length)
      suggestions.push({
        icon: InputIcon,
        title: t('dashboard.importFromAnotherTool'),
        line: t('dashboard.importLine'),
        href: '/settings/import',
      });
    if (readyHost && servers.length === 1)
      suggestions.push({
        icon: ServerIcon,
        title: t('dashboard.connectAnotherServer'),
        line: t('dashboard.runTheAgentOnA'),
        href: '/servers/new',
      });
    if (!lists.NotificationChannel.some((r) => !r.template && (r.state === 'Enabled' || r.info.enabled)))
      suggestions.push({
        icon: BellIcon,
        title: t('dashboard.sendAlertsSomewhere'),
        line: t('dashboard.slackDiscordNtfyEmailAnd'),
        href: '/alerts/channels/new',
      });
    if (askApp && !app.loading && !app.fault && !(app.value?.configured && app.value.installations))
      suggestions.push({
        icon: BranchIcon,
        title: t('dashboard.connectGithub'),
        line: t('dashboard.deployFromPrivateRepositoriesAnd'),
        href: app.value ? '/settings/github' : '/settings/providers',
      });
    if (users.value && users.value.filter((u) => !u.service_user).length <= 1)
      suggestions.push({
        icon: UsersIcon,
        title: t('dashboard.addPeople'),
        line: t('dashboard.giveEachPersonTheirOwn'),
        href: '/settings/users',
      });
  }
  const hide = () => {
    try {
      localStorage.setItem(HIDE_KEY, '1');
    } catch {
      // a browser that keeps nothing: hidden for this visit
    }
    setHidden(true);
  };
  return { steps, left, hide, ready: loaded, connectFirst, connection, suggestions };
}
export type Setup = ReturnType<typeof useSetup>;

/** A fresh install's checklist: each step's action leads to its page. */
export function Welcome({ setup }: { setup: Setup }) {
  return (
    <SetupChecklist
      data-dash="setup"
      className="min-w-0 wrap-anywhere max-sm:[&_li]:grid max-sm:[&_li]:grid-cols-[auto_minmax(0,1fr)] max-sm:[&_li>button]:col-start-2 max-sm:[&_li>button]:justify-self-start"
      data-page-part="1"
      title={t('dashboard.gettingStarted')}
      steps={setup.steps}
    />
  );
}

/** Optional suggestions can be hidden without hiding the two setup milestones. */
export function SetupLine({ setup }: { setup: Setup }) {
  return (
    <Section
      title={t('dashboard.optionalSetup')}
      actions={
        <Button variant="ghost" size="xs" onClick={setup.hide}>
          {t('dashboard.hide')}
        </Button>
      }
      flush
    >
      <ul data-dash="setup-line" className="grid py-1">
        {setup.suggestions.map((s) => (
          <li key={s.href}>
            <A
              href={s.href}
              morph={false}
              className="flex items-center gap-2.5 px-4 py-2 text-ui outline-none hover:bg-accent focus-visible:focus-ring"
            >
              <s.icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span>{s.title}</span>
                <span className="text-meta text-muted-foreground">{s.line}</span>
              </span>
              <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            </A>
          </li>
        ))}
      </ul>
    </Section>
  );
}
