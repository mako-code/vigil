/**
 * What the server page's tabs share: the record they are handed, what the person may do on the server beyond its
 * level (the specifics GetServer reports), how an image is said in a row, and "Remove unused" for the Images and
 * Volumes tabs.
 *
 * Who may run an execution is never decided here: `ExecButton` and `useLacksExecute()` read its level from Core's
 * EXECUTIONS meta (PruneVolumes and DeleteVolume need Manage once Core says so), so a tab hides what the person lacks
 * without a list of its own.
 */
import { TrashIcon } from '@/etro/ui/icons';
import type { FullResource } from '../../lib/resource';
import { ExecButton, waitForRun } from '../../components/run';
import { useAsk } from '../../components/AskFirst';
import { t } from '../../i18n';

/** a server's full record (GetServer), as the page hands it to its tabs */
export type ServerRecord = FullResource<'Server'>;

/** what the person may do on the server beyond running its executions (levels and specifics, as GetServer reports them) */
export interface ServerCan {
  /** Manage: new containers, networks, keys, settings */
  write: boolean;
  /** Operate or Manage */
  execute: boolean;
  /** the Inspect specific: inspecting images, networks, the network map */
  inspect: boolean;
  /** the Processes specific: the host's process list */
  processes: boolean;
  /** the Attach specific: point resources at it (adopt a compose project as an app) */
  attach: boolean;
  /** the Terminal specific: a shell on it or in one of its containers */
  terminal: boolean;
}

export function serverCan(s: Pick<ServerRecord, 'permission'> | undefined): ServerCan {
  const perm = s?.permission ?? { level: 'None', specific: [] };
  const sp = new Set(perm.specific);
  return {
    write: perm.level === 'Manage',
    execute: perm.level === 'Manage' || perm.level === 'Operate',
    inspect: sp.has('Inspect'),
    processes: sp.has('Processes'),
    attach: sp.has('Attach'),
    terminal: sp.has('Terminal'),
  };
}

/** an image as a row says it: a digest cut to its start ("sha256:a7dbc319b143") */
export const imageWords = (image: string | undefined) =>
  image ? image.replace(/(sha256:[0-9a-f]{12})[0-9a-f]+/, '$1') : t('server.noImage');

/** a container's state as its row says it: unhealthy when its health check says so */
export const ctrState = (c: { state: string; health?: string }) => (c.health === 'unhealthy' ? 'unhealthy' : c.state);

/**
 * "Remove unused" on the Images and Volumes tabs: the prune (with `all`, so it reaches every unused one the tab
 * counts), asked first with how many go and how much space they take. Not drawn for someone the prune's level
 * excludes. `onDone` runs when the prune ends, well or not (the tab reads its list again).
 */
export function RemoveUnused(p: {
  name: 'PruneImages' | 'PruneVolumes';
  server: { id: string };
  title: string;
  body: string;
  onDone: () => void;
  className?: string;
}) {
  const { ask, Asking } = useAsk();
  return (
    <>
      <ExecButton
        name={p.name}
        params={{ server: p.server.id, all: true }}
        label={t('server.removeUnused')}
        icon={<TrashIcon aria-hidden="true" />}
        variant="ghost"
        className={p.className}
        confirm={() => ask({ title: p.title, body: p.body, confirm: t('server.remove'), danger: true })}
        onStarted={(u) => void waitForRun(u.id).then(p.onDone, p.onDone)}
      />
      <Asking />
    </>
  );
}
