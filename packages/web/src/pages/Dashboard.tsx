/**
 * The Dashboard: the watch, in a console's first screen. One glance answers "is
 * everything OK, what wants me, what changed".
 *
 *   the header     the health line in numbers ("7 apps, 5 running · 2 servers, 1 unreachable · 5 open alerts · 1 waits
 *                  for your decision"), on a fresh install the setup line instead; the tag filter, Connect a server,
 *                  Deploy an app (or connect the first server)
 *   the figures    one compact row: apps, servers, containers, runs of the last day, sandboxes when there are any; each
 *                  exception word opens the list filtered to it (dashboard/Figures)
 *   what wants you open alerts in the main column, the requests the person may decide beside them, above the fold
 *   the columns    the work (what changed, the apps that want a look, the servers with their meters) beside what keeps
 *                  it safe (ready to apply, secrets, security for those who may read the audit log, setup's last steps)
 *
 * A fresh install (no app yet) gets the setup checklist instead of the figures. Under 1080 px one column, what wants the
 * person first. Tags (`?tags=`) narrow resource counts and changes. Fleet-wide figures are labelled. Every row opens its page.
 */
import { useMemo, useState, useEffect, type ReactNode } from 'react';
import { RESOURCE_TYPES, type ResourceType } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { RocketIcon, ServerIcon } from '@/etro/ui/icons';
import { Columns, ListHeader, Page } from '../components/page';
import { YoursToDecide } from '../components/ApprovalRequests';
import { TagFilter, tagsOf } from '../components/TagPicker';
import { read } from '../lib/api';
import { mayReadAudit } from '../lib/access';
import { approvals } from '../lib/approvals';
import { useMayDeployApp } from '../lib/attach';
import { duration, list, opWords, stageWords } from '../lib/format';
import { onLive } from '../lib/live';
import { useRead } from '../lib/reads';
import { current } from '../lib/snapshot';
import { go, setQuery, useQuery } from '../lib/router';
import { useMediaQuery } from '../lib/media';
import { useValue } from '../lib/signal';
import { mayCreate, store, useUser, type ListItem, type UpdateItem } from '../lib/store';
import { appsFirst, attentionOf, changesOf, glance, type SecretChange, type Words } from './dashboard/model';
import { Figures } from './dashboard/Figures';
import { OpenList } from './dashboard/OpenList';
import { WhatChanged } from './dashboard/WhatChanged';
import { Apps } from './dashboard/Apps';
import { Servers } from './dashboard/Servers';
import { Secrets } from './dashboard/Secrets';
import { Security } from './dashboard/Security';
import { SetupLine, useSetup, Welcome } from './dashboard/Setup';
import { t } from '../i18n';

const WORDS: Words = { t, op: opWords, stage: stageWords, duration, list: (xs) => list(xs) };

/** the latest secret changes, read again after a secret's run; `null` until the first read answers */
function useSecretChanges(): SecretChange[] | null {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let soon: ReturnType<typeof setTimeout> | undefined;
    const off = onLive((e) => {
      if (e.type !== 'run' || e.run.status !== 'Complete' || !/Secret|Environment/.test(e.run.operation)) return;
      clearTimeout(soon);
      soon = setTimeout(() => setTick((n) => n + 1), 800);
    });
    return () => {
      off();
      clearTimeout(soon);
    };
  }, []);
  const [changes, setChanges] = useState<SecretChange[] | null>(null);
  useEffect(() => {
    let gone = false;
    // best-effort: someone who may read no secret sees the runs alone
    read('ListSecretChanges', { limit: 30 }).then(
      (cs) => !gone && setChanges(cs ?? []),
      () => !gone && setChanges([]),
    );
    return () => {
      gone = true;
    };
  }, [tick]);
  return changes;
}

export function Dashboard() {
  const lists = useValue(store.lists);
  const alerts = useValue(store.alerts);
  const alertsRead = useValue(store.alertsRead);
  const queue = useValue(approvals.waitingRead);
  const loaded = useValue(store.loaded);
  const updates = useValue(store.updates);
  const running = useValue(store.running);
  const coreTags = useValue(store.tags);
  const user = useUser();
  const mayDeploy = useMayDeployApp();
  useValue(approvals.waiting);
  const wide = useMediaQuery('(min-width: 1080px)');

  // Only a resource’s own tags count. Keep the hosts its apps depend on separate.
  const tags = tagsOf(useQuery());
  const tagKey = tags.join(',');
  const tagged = (r: ListItem) => tags.every((x) => r.tags.includes(x));
  const listOf = (type: ResourceType) => lists[type].filter((r) => !r.template && tagged(r));
  const apps = listOf('App');
  const servers = listOf('Server');
  const sandboxes = listOf('Sandbox');
  const scope = list(tags.map((id) => coreTags.find((x) => x.id === id)?.name ?? id));
  const hosts = new Set(apps.map((a) => ('server_id' in a.info ? a.info.server_id : undefined)));
  const dependencies = tags.length ? lists.Server.filter((s) => !s.template && !tagged(s) && hosts.has(s.id)) : [];
  // the tags the filter offers: the person's own, never Core's (`system`, on the workflows Core makes for itself)
  const system = new Set(coreTags.filter((x) => x.name === 'system').map((x) => x.id));
  const offered = RESOURCE_TYPES.flatMap((type) => lists[type].filter((r) => !r.template)).map((r) => ({
    tags: r.tags.filter((id) => !system.has(id)),
  }));
  // Figures start with the first saved app. Setup stays until a deploy succeeds.
  const fresh = loaded && !lists.App.some((r) => !r.template);

  const attention = useMemo(
    () => attentionOf(lists, alerts, (r) => tags.every((x) => r.tags.includes(x)), RESOURCE_TYPES),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lists, alerts, tagKey],
  );
  const alertsOpen = attention.filter((a) => a.alert);
  const toApply = attention.filter((a) => !a.alert);

  // what changed: the runs reach further back than the store's latest (read once); what happens while the page is open
  // comes from the store, live
  const older = useRead(() => read('ListActivity', { limit: 400 }), [], { fallback: [] });
  const secretChanges = useSecretChanges();
  const changes = useMemo(() => {
    const all = new Map<string, UpdateItem>();
    for (const u of older.value ?? []) all.set(u.id, u);
    for (const u of updates) all.set(u.id, running[u.id] ?? u);
    for (const u of Object.values(running)) all.set(u.id, u);
    const onTagged = (target: { type: string; id: string }) => {
      if (!RESOURCE_TYPES.includes(target.type as ResourceType)) return !tags.length;
      const r = store.find(target.type as ResourceType, target.id);
      return !!r && tags.every((x) => r.tags.includes(x));
    };
    const list = [...all.values()];
    // secret changes have no resource to carry a tag: with tags chosen, only the runs on what is tagged
    return changesOf(tags.length ? list.filter((u) => onTagged(u.target)) : list, {
      held: (id) => !!running[id],
      secrets: tags.length ? [] : (secretChanges ?? []),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [older.value, updates, running, secretChanges, tagKey, lists]);

  const setup = useSetup(mayDeploy);

  /** the header's line: what there is, in numbers; on a fresh install, where setting up stands */
  let sub: string;
  if (fresh && !tags.length) {
    const local = servers.find((s) => s.state === 'Ok') ?? servers[0];
    const host = !local
      ? ''
      : local.state !== 'Ok'
        ? t('dashboard.nameIsNotReachableYet', { name: local.name })
        : t('dashboard.nameIsConnected', { name: local.name, n: current(alertsRead) ? alertsOpen.length : 0 });
    sub = [host, setup.ready && setup.left ? t('dashboard.stepsLeft', { n: setup.left }) : ''].filter(Boolean).join(' ');
  } else {
    sub = glance(
      WORDS,
      apps,
      servers,
      current(alertsRead) ? alertsOpen.length : undefined,
      current(queue) ? approvals.mine().length : 0,
      !!scope,
    );
    if (scope) sub = `${t('dashboard.taggedScope', { tags: scope })} · ${sub}`;
    if (scope && current(alertsRead) && alerts.length !== alertsOpen.length) {
      sub += ` · ${t('dashboard.fleetAlerts', { n: alerts.length })}`;
    }
  }

  const actions = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {/* offered once the person has a tag of their own on something */}
      <TagFilter items={offered} value={tags} onChange={(ids) => setQuery({ tags: ids.join(','), tag: null })} />
      {setup.ready && mayCreate('Server') ? (
        <Button
          data-dash="connect"
          variant={setup.connectFirst ? 'default' : 'outline'}
          onClick={(e) => go(setup.connection.href, { from: e.currentTarget })}
        >
          <ServerIcon aria-hidden="true" />
          {setup.connection.label}
        </Button>
      ) : null}
      {setup.ready && mayDeploy ? (
        <Button
          data-dash="deploy"
          variant={setup.connectFirst ? 'outline' : 'default'}
          onClick={(e) => go('/apps/new', { from: e.currentTarget })}
        >
          <RocketIcon aria-hidden="true" />
          {setup.connectFirst ? t('dashboard.draftApp') : t('dashboard.deployAnApp')}
        </Button>
      ) : null}
    </div>
  );

  // what wants the person, the work, and what keeps the fleet safe
  const part: Record<string, ReactNode> = {
    alerts: alertsOpen.length || !current(alertsRead) ? <OpenList key="alerts" kind="alerts" items={alertsOpen} /> : null,
    decide: <YoursToDecide key="decide" />,
    apply: toApply.length ? <OpenList key="apply" kind="apply" items={toApply} /> : null,
    // drawn anew once both reads have answered: what they bring is the list's content, not news to announce (Etro's
    // list says each item that arrives after it first drew in its live region, in the language of that moment)
    changed: !fresh ? (
      <WhatChanged key={older.value && secretChanges ? 'changed' : 'changed-reading'} changes={changes} words={WORDS} />
    ) : null,
    apps: apps.length ? <Apps key="apps" items={appsFirst(apps)} /> : null,
    servers: <Servers key="servers" servers={servers} scope={scope} dependencies={dependencies} />,
    secrets: <Secrets key="secrets" />,
    security: mayReadAudit(user) ? <Security key="security" /> : null,
    setup: setup.ready && setup.suggestions.length > 0 ? <SetupLine key="setup" setup={setup} /> : null,
  };
  const of = (...ids: string[]) => ids.map((id) => part[id]);

  return (
    <Page kind="list">
      <ListHeader title={t('dashboard.dashboard')} description={sub || undefined} actions={actions} />
      <div className="grid min-w-0 gap-5 px-5 pt-5">
        {!fresh ? <Figures apps={apps} servers={servers} sandboxes={sandboxes} tags={tags} /> : null}
        {setup.ready && setup.left > 0 ? <Welcome setup={setup} /> : null}
        <div data-page-part="2" className="min-w-0">
          {wide ? (
            <Columns main={of('alerts', 'changed', 'apps', 'servers')} side={of('decide', 'apply', 'secrets', 'security', 'setup')} />
          ) : (
            <div className="grid min-w-0 gap-5">
              {of('alerts', 'decide', 'apply', 'changed', 'apps', 'servers', 'secrets', 'security', 'setup')}
            </div>
          )}
        </div>
      </div>
    </Page>
  );
}
