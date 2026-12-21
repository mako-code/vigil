/**
 * Check for new commits on an app's page: how often its repository is asked, when it last was, what went wrong (in
 * amber, in the reader's language when Core gave its code), and "Check now" for someone who may run it.
 *
 *   const poll = useCommitPoll(app.id, git, [JSON.stringify(c.deploy_on)]);
 *   poll.value?.on ? <CommitPolling app={app.id} name={app.name} poll={poll} canExec={canExec} /> : undefined
 */
import type { PollState } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { RefreshIcon } from '@/etro/ui/icons';
import { read } from '../lib/api';
import { useRead, type Read } from '../lib/reads';
import { runExecution } from '../lib/run';
import { ago } from '../lib/format';
import { useWork } from './use-work';
import { t, tk } from '../i18n';

/** How an app's Check for new commits stands (GetPushDelivery's `poll`); not read for an app that deploys from no repository. */
export function useCommitPoll(app: string, fromGit: boolean, deps: unknown[]): Read<PollState | undefined> {
  return useRead(() => read('GetPushDelivery', { target: { type: 'App', id: app } }).then((r) => r.poll), fromGit ? [app, ...deps] : null);
}

export function CommitPolling({
  app,
  name,
  poll,
  canExec,
}: {
  app: string;
  name: string;
  poll: Read<PollState | undefined>;
  canExec: boolean;
}) {
  const work = useWork();
  const p = poll.value;
  if (!p?.on) return null;
  const every = Math.round((p.every_s ?? 300) / 60);
  const words = [
    p.via === 'github-app' ? t('parts.pollThroughTheApp', { every }) : t('parts.pollEvery', { every }),
    p.checked_at ? t('parts.pollLastChecked', { ago: ago(p.checked_at) }) : t('parts.pollFirstCheckSoon'),
    p.found_at ? t('parts.pollLastFound', { ago: ago(p.found_at) }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  // the check is a run of its own: what it found is read once it ends (half a minute at most)
  const check = () =>
    void work.run(async () => {
      const u = await runExecution('CheckForCommits', { app }, name);
      for (let i = 0; u && i < 60; i++) {
        if ((await read('GetRun', { id: u.id })).status === 'Complete') break;
        await new Promise((r) => setTimeout(r, 500));
      }
      poll.refetch();
    });
  return (
    <span className="grid gap-1">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>{words}</span>
        {canExec ? (
          <Button variant="ghost" size="xs" working={work.working} seal={work.seal} onClick={check}>
            <RefreshIcon aria-hidden="true" />
            {t('parts.checkNow')}
          </Button>
        ) : null}
      </span>
      {p.error ? (
        <span role="status" className="text-warning-text">
          {p.error_said ? tk(p.error_said.code, p.error_said.params as never, p.error) : p.error}
        </span>
      ) : null}
    </span>
  );
}
