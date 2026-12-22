/**
 * A named volume, reached from its server's Volumes tab; the crumbs read Servers / <server>
 * / Volumes / <volume>.
 *
 *   the header   its name, its size and who mounts it as chips, the facts (on which server, driver, scope, age, mount
 *                point); Back up now (Manage on the server), then More: Delete volume (only once nothing mounts it;
 *                it asks first)
 *   Overview     which containers mount it where (each opens its container), what it holds at the top (each opens in
 *                Files); beside them its last three backups and its labels
 *   Files        what it holds as columns at the card's width (each folder read when it is opened, a file shown in the
 *                last column, the README at the top while nothing is chosen); with Manage: Upload, New folder, Rename or
 *                move, Delete, and a text file edited under the columns (volume/files.tsx)
 *   Backups      every backup (Restore, Download, Delete; the row opens its files), and the server's rules that back it
 *                up on a schedule (volume/backups.tsx)
 *
 * The person's level on the server (GetServer, through useResource) decides what is drawn: the executions' levels are
 * Core's EXECUTIONS meta (BackupVolume and DeleteVolume, read by ExecButton and useLacksExecute), the file changes need
 * Manage.
 */
import { Children, useEffect, useState } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import {
  ArchiveIcon,
  ContainerIcon,
  DatabaseIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  HardDriveIcon,
  TrashIcon,
} from '@/etro/ui/icons';
import { read } from '../lib/api';
import { useRead } from '../lib/reads';
import { useResource } from '../lib/resource';
import { useLacksExecute } from '../lib/access';
import { runExecution } from '../lib/run';
import { mayLeave } from '../lib/drafts';
import { A, go, setQuery, useTab } from '../lib/router';
import { ago, bytes, dateTime } from '../lib/format';
import { Columns, Page, ResourceHeader, Section, TabBody } from '../components/page';
import { useAsk } from '../components/AskFirst';
import { runEndToast, waitForRun } from '../components/run';
import { FaultNotice } from '../components/FaultNotice';
import { StateMark } from '../components/StateMark';
import { Empty, Mono } from '../components/app-parts';
import { MoreButton } from '../components/ResourceMenu';
import { ListNote, MonoCell, NameCell, Row, TableNote } from './fleet-ui';
import { ColumnBrowser, FolderTrail, useFolders, type ColNode } from './volume/columns';
import { AtTop, FileActions, FileEditor, Preview, joinPath, parentOf, saidOfMore, type Changed, type Entry } from './volume/files';
import { BackUpDialog, BackupPlan, BackupsList, madeBy, newestFirst, type Backup } from './volume/backups';
import { Msg, t } from '../i18n';
import { containerKey, containerHref } from '../lib/paths';

const TABS = ['overview', 'files', 'backups'] as const;
/** the folders a path inside the volume passes through ('/a/b' → ['/a', '/a/b']) */
const pathTo = (to: string) => {
  const parts = to.split('/').filter(Boolean);
  return parts.map((_, i) => `/${parts.slice(0, i + 1).join('/')}`);
};
const under = (k: string, gone: string) => k === gone || k.startsWith(`${gone}/`);
const README = /^readme(\.(md|markdown|txt))?$/i;

export function VolumePage({ server, volume: name }: { server: string; volume: string }) {
  const r = useResource('Server', server);
  const sid = r.full?.id ?? r.item?.id ?? server;
  const serverName = r.full?.name ?? r.item?.name;
  const canWrite = r.canWrite;
  const lacks = useLacksExecute();
  const tab = useTab(TABS);
  const pick = (x: string) => setQuery({ tab: x === 'overview' ? null : x });

  const usage = useRead(() => read('GetVolumeUsage', { server: sid, volume: name }), [sid, name]);
  const vol = usage.value?.volume ?? undefined;
  const users = usage.value?.containers ?? [];
  const sized = vol?.size !== undefined && vol.size >= 0;
  const backups = useRead(() => read('ListVolumeBackups', { server: sid, volume: name }), [sid, name]);
  const [backingUp, setBackingUp] = useState(false);

  // its folders, each read when it is opened
  const f = useFolders<Entry>((dir) =>
    read('BrowseVolume', { server: sid, volume: name, path: dir }).then((x) => {
      saidOfMore(x.entries.length, x.total, dir);
      return x.entries;
    }),
  );
  const top = f.dirs['/'];
  const topFault = f.faults['/'];
  const [path, setPath] = useState<string[]>([]);
  const entryAt = (p: string) => f.dirs[parentOf(p)]?.find((e) => e.name === p.slice(p.lastIndexOf('/') + 1));
  // the top, and every folder the browser has open, read (each once)
  const known = path.join('\n');
  useEffect(() => {
    f.load('/');
    for (const p of path) if (entryAt(p)?.dir) f.load(p);
  }, [known, f.dirs]);
  const build = (dir: string): ColNode[] =>
    (f.dirs[dir] ?? []).map((e) => {
      const id = joinPath(dir, e.name);
      const kids = f.dirs[id];
      return {
        id,
        label: e.name,
        icon: e.dir ? FolderIcon : FileTextIcon,
        meta: e.dir ? (kids ? String(kids.length) : '') : bytes(e.size),
        kids: e.dir ? (kids ? build(id) : null) : undefined,
      };
    });
  const chosen = (() => {
    const last = path[path.length - 1];
    const e = last ? entryAt(last) : undefined;
    return last && e ? { path: last, dir: e.dir } : null;
  })();
  // the folder new things go into: the chosen folder, or the chosen file's
  const folder = !chosen ? '/' : chosen.dir ? chosen.path : parentOf(chosen.path);
  const readme = top?.find((x) => !x.dir && README.test(x.name));
  const [editing, setEditing] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  const changed: Changed = (again, to, gone) => {
    if (gone && editing && under(editing, gone)) setEditing(null);
    if (gone) {
      f.drop(gone);
      if (to === undefined && path.some((x) => under(x, gone))) setPath(path.filter((x) => !under(x, gone)));
    }
    // its size (the header's chip and the facts) is read again after any change to what it holds
    usage.refetch();
    // read again in place (what is shown stays until the new listing is in); what went is not read at its old path
    for (const x of new Set(again)) if (!gone || !under(x, gone)) f.load(x, true);
    if (to !== undefined) setPath(pathTo(to));
  };
  /** open a path of the volume in the Files tab (from the Overview's rows) */
  const browse = (to?: string) => {
    if (to) setPath(pathTo(to));
    pick('files');
  };

  const { ask, Asking } = useAsk();
  const deleteParams = { server: sid, volume: name };
  const remove = async () => {
    const ok = await ask({
      title: t('volume.deleteName', { name }),
      body: t('volume.everythingInItGoesFor'),
      confirm: t('volume.deleteVolume'),
      danger: true,
    });
    if (!ok) return;
    const u = await runExecution('DeleteVolume', deleteParams, name);
    if (!u) return;
    waitForRun(u.id).then(
      () => go(`/servers/${sid}?tab=volumes`, { force: true }),
      (e) => runEndToast('DeleteVolume', e),
    );
  };
  const more = lacks('DeleteVolume', deleteParams)
    ? []
    : [
        {
          label: t('volume.deleteVolume'),
          icon: TrashIcon,
          danger: true,
          disabled: !usage.value || users.length > 0,
          why: users.length ? t('volume.containersStillUseIt') : undefined,
          onSelect: () => void remove(),
        },
      ];

  const facts = (
    <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
      <span>
        <Msg
          k="volume.volumeOnServer"
          values={{
            server: serverName ?? 'none',
            link: (inner) =>
              serverName ? (
                <A
                  key="server"
                  href={`/servers/${sid}`}
                  morph={false}
                  className="text-foreground underline underline-offset-4 hover:text-mark"
                >
                  {Children.toArray(inner)}
                </A>
              ) : (
                Children.toArray(inner)
              ),
          }}
        />
      </span>
      {vol ? (
        <>
          <span>{t('volume.driverDriver', { driver: vol.driver })}</span>
          <span>{t('volume.scopeScope', { scope: vol.scope })}</span>
          {vol.created ? <span>{t('volume.madeAgo', { ago: ago(vol.created) })}</span> : null}
          <Mono copy={vol.mountpoint} className="text-meta">
            {vol.mountpoint}
          </Mono>
        </>
      ) : null}
    </span>
  );
  const chips = vol ? (
    <>
      {sized ? (
        <Badge variant="outline" title={t('volume.whatItHolds')}>
          <DatabaseIcon aria-hidden="true" />
          {bytes(vol.size)}
        </Badge>
      ) : null}
      <Badge variant="outline">
        <ContainerIcon aria-hidden="true" />
        {users.length ? t('volume.mountedByUserscountOtherContainers', { usersCount: users.length }) : t('volume.notMounted')}
      </Badge>
    </>
  ) : null;
  const backUp = lacks('BackupVolume', deleteParams) ? undefined : () => setBackingUp(true);
  const actions = (
    <>
      {backUp ? (
        <Button onClick={backUp}>
          <ArchiveIcon aria-hidden="true" />
          {t('volume.backUpNow')}
        </Button>
      ) : null}
      <MoreButton size="icon" items={more} />
    </>
  );

  const settings = useRead(() => read('GetVolumeBackupSettings', { server: sid }), tab === 'backups' ? [sid] : null);

  const topRead = { fault: topFault, refetch: () => f.load('/', true) };
  const total = top?.length ?? 0;

  let body;
  if (tab === 'overview') {
    const labels = Object.entries(vol?.labels ?? {}).filter(([k]) => !k.startsWith('com.docker.compose.'));
    const sorted = [...(top ?? [])].sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    const refused = topFault?.kind === 'forbidden';
    body = (
      <Columns
        main={
          <>
            <Section title={t('volume.mountedBy')} description={users.length ? t('count.container', { n: users.length }) : undefined} flush>
              {users.length ? null : usage.value ? (
                <TableNote>{t('volume.noContainerItKeepsIts')}</TableNote>
              ) : usage.fault ? null : (
                <TableNote>
                  <span role="status">{t('parts.reading')}</span>
                </TableNote>
              )}
              {users.length ? (
                <Table caption={t('volume.mountedBy')} containerClassName="rounded-none border-0 bg-transparent">
                  <TableHeader>
                    <TableRow>
                      <TableHead className="ps-4">{t('volume.container')}</TableHead>
                      <TableHead>{t('fleet.state')}</TableHead>
                      <TableHead>{t('volume.mountedAt')}</TableHead>
                      <TableHead>{t('volume.access')}</TableHead>
                      <TableHead className="pe-4">{t('volume.owner')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {users.map((c) => (
                      <TableRow key={c.name} className="relative" data-morph-key={containerKey(sid, c.name)}>
                        <TableCell className="max-w-[18rem] ps-4">
                          <NameCell
                            href={containerHref(sid, c.name)}
                            morph
                            lead={
                              <span className="grid size-7 place-items-center rounded-md bg-muted text-muted-foreground">
                                <ContainerIcon aria-hidden="true" className="size-3.5" />
                              </span>
                            }
                            name={c.name}
                          />
                        </TableCell>
                        <TableCell>
                          <StateMark state={c.state} />
                        </TableCell>
                        <TableCell className="max-w-[16rem]">
                          <MonoCell>{c.mounts.map((m) => m.destination).join(', ')}</MonoCell>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {c.mounts.every((m) => m.rw) ? t('volume.readAndWrite') : t('volume.readOnly')}
                        </TableCell>
                        <TableCell className="pe-4 text-muted-foreground">{c.owner?.name ?? '—'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : null}
            </Section>
            <Section
              title={t('volume.whatItHolds')}
              description={
                total
                  ? t('volume.tAtTheTopV', {
                      t: t('count.item', { n: total }),
                      v: sized ? ` ${t('volume.bytesInAll', { bytes: bytes(vol!.size) })}` : '',
                    })
                  : undefined
              }
              actions={
                refused ? undefined : (
                  <Button variant="ghost" size="sm" onClick={() => browse()}>
                    <FolderOpenIcon aria-hidden="true" />
                    {t('volume.browseTheFiles')}
                  </Button>
                )
              }
              flush
            >
              {refused ? (
                <TableNote>{t('volume.cantLookInside', { server: serverName ?? sid })}</TableNote>
              ) : topFault ? (
                <div className="p-3">
                  <FaultNotice of={topRead} />
                </div>
              ) : !top ? (
                <TableNote>
                  <span role="status">{t('parts.reading')}</span>
                </TableNote>
              ) : !total ? (
                <TableNote>{t('volume.nothingYet')}</TableNote>
              ) : null}
              {sorted.length ? (
                <>
                  <div role="list" aria-label={t('volume.atTheTop')} className="grid gap-px p-1.5">
                    {sorted.slice(0, 8).map((e) => {
                      const kids = f.dirs[joinPath('/', e.name)];
                      return (
                        <Row
                          key={e.name}
                          dense
                          lead={
                            e.dir ? (
                              <FolderIcon aria-hidden="true" className="size-4 text-muted-foreground" />
                            ) : (
                              <FileTextIcon aria-hidden="true" className="size-4 text-muted-foreground" />
                            )
                          }
                          headline={e.name}
                          supporting={t('volume.tChangedAgo', {
                            t: e.dir ? (kids ? t('count.item', { n: kids.length }) : t('volume.aFolder')) : bytes(e.size),
                            ago: ago(e.mtime),
                          })}
                          onOpen={() => browse(joinPath('/', e.name))}
                        />
                      );
                    })}
                  </div>
                  {sorted.length > 8 ? <ListNote>{t('volume.andNMoreAtThe', { n: sorted.length - 8 })}</ListNote> : null}
                </>
              ) : null}
            </Section>
          </>
        }
        side={
          <>
            <LastBackups list={backups} canBackUp={!!backUp} onAll={() => pick('backups')} onBackUp={backUp} />
            {labels.length ? (
              <Section title={t('volume.itsLabels')}>
                <span className="flex flex-wrap gap-1.5">
                  {labels.map(([k, v]) => (
                    <Badge key={k} variant="outline" className="max-w-full font-mono">
                      <span className="truncate">
                        {k}={v}
                      </span>
                    </Badge>
                  ))}
                </span>
              </Section>
            ) : null}
          </>
        }
      />
    );
  } else if (tab === 'files') {
    const failedHere = [...path].reverse().find((p) => f.faults[p]);
    body = (
      <Section
        title={t('volume.files')}
        description={
          top
            ? t('volume.tAtTheTopV', { t: t('count.item', { n: total }), v: canWrite ? '' : ` ${t('volume.readOnly2')}` })
            : topFault
              ? undefined
              : t('volume.reading')
        }
        flush
      >
        <div className="grid min-w-0 gap-3 px-4 py-3">
          {/* where the browser is, and what acts on it beside it (they wrap under it on a phone) */}
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <FolderTrail
              label={t('volume.whereInTheVolume')}
              top={name}
              parts={(chosen?.dir ? path : path.slice(0, -1)).map((x) => x.slice(x.lastIndexOf('/') + 1))}
              onGo={(depth) => setPath(path.slice(0, depth))}
            />
            {canWrite && top ? (
              <span className="flex flex-wrap items-center gap-1">
                <FileActions server={sid} volume={name} folder={folder} chosen={chosen} onChanged={changed} />
              </span>
            ) : null}
          </div>
          <FaultNotice of={topRead} />
          {failedHere ? <FaultNotice of={{ fault: f.faults[failedHere], refetch: () => f.load(failedHere, true) }} /> : null}
          {top ? (
            total ? (
              <ColumnBrowser
                label={t('volume.filesInName', { name })}
                root={build('/')}
                path={path}
                onPath={setPath}
                preview={(n) => (
                  <Preview
                    server={sid}
                    volume={name}
                    path={n.id}
                    entry={entryAt(n.id)}
                    rev={rev}
                    editing={editing === n.id}
                    onEdit={canWrite ? () => void mayLeave().then((ok) => ok && setEditing(n.id)) : undefined}
                  />
                )}
                idle={
                  <AtTop
                    entries={top}
                    size={sized ? vol!.size : undefined}
                    onOpen={(x) => setPath([x])}
                    readme={
                      readme ? <Preview server={sid} volume={name} path={joinPath('/', readme.name)} entry={readme} rev={rev} /> : undefined
                    }
                  />
                }
              />
            ) : (
              <Empty icon={FolderIcon} title={t('volume.empty')} line={t('volume.nothingIsStoredInThis')} />
            )
          ) : topFault ? null : (
            <p role="status" className="py-6 text-center text-ui text-muted-foreground">
              {t('volume.readingItsFiles')}
            </p>
          )}
        </div>
        {editing ? (
          <FileEditor
            key={editing}
            server={sid}
            volume={name}
            path={editing}
            onClose={() => setEditing(null)}
            onSaved={() => {
              setRev((n) => n + 1);
              changed([parentOf(editing)]);
            }}
          />
        ) : null}
      </Section>
    );
  } else {
    body = (
      <div className="grid min-w-0 gap-5">
        <BackupsList
          server={sid}
          volume={name}
          list={backups}
          users={users}
          size={sized ? vol!.size : undefined}
          canWrite={canWrite}
          onBackUp={backUp}
        />
        <BackupPlan server={sid} volume={name} settings={settings} />
      </div>
    );
  }

  return (
    <Page kind="resource">
      {/* drawn at once from the route and never replaced: a row of the server's Volumes tab grows into it */}
      <ResourceHeader
        morphKey={`vol:${server}:${name}`}
        title={
          <span className="inline-flex max-w-full min-w-0 items-center gap-2.5">
            <HardDriveIcon aria-hidden="true" className="size-6 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate">{name}</span>
          </span>
        }
        titleText={name}
        chips={chips}
        facts={facts}
        actions={actions}
        tabs={[
          { id: 'overview', label: t('volume.overview') },
          { id: 'files', label: t('volume.files'), count: top && total ? total : undefined },
          { id: 'backups', label: t('volume.backups'), count: backups.value?.length || undefined },
        ]}
        tab={tab}
        onTabChange={pick}
      />
      {usage.fault ? (
        <div className="px-5 pt-4">
          <FaultNotice of={usage} />
        </div>
      ) : null}
      <TabBody tab={tab}>{body}</TabBody>
      <BackUpDialog
        open={backingUp}
        onClose={() => setBackingUp(false)}
        server={sid}
        volume={name}
        users={users}
        onDone={backups.refetch}
      />
      <Asking />
    </Page>
  );
}

/** Its last three backups, newest first (when, how large, where, who or which rule); all of them on the Backups tab. */
function LastBackups(p: { list: { value?: Backup[]; fault?: unknown }; canBackUp: boolean; onAll: () => void; onBackUp?: () => void }) {
  const all = newestFirst(p.list.value);
  return (
    <Section
      title={t('volume.backups')}
      description={
        all.length ? t('volume.tTheLastAgo', { t: t('count.backup', { n: all.length }), ago: ago(all[0]!.created_at) }) : undefined
      }
      actions={
        // none yet, it offers to back it up: only to whoever may
        all.length ? (
          <Button variant="ghost" size="sm" onClick={p.onAll}>
            {t('volume.allBackups')}
          </Button>
        ) : p.canBackUp && p.list.value ? (
          <Button variant="ghost" size="sm" onClick={p.onBackUp}>
            {t('volume.backItUp')}
          </Button>
        ) : undefined
      }
      flush
    >
      {all.length ? null : p.list.value ? (
        <TableNote>{t('volume.noneYet')}</TableNote>
      ) : p.list.fault ? null : (
        <TableNote>
          <span role="status">{t('parts.reading')}</span>
        </TableNote>
      )}
      {all.length ? (
        <div role="list" aria-label={t('volume.theLastBackups')} className="grid gap-px p-1.5">
          {all.slice(0, 3).map((b) => (
            <Row
              key={b.id}
              dense
              lead={<ArchiveIcon aria-hidden="true" className="size-4 text-muted-foreground" />}
              headline={dateTime(b.created_at)}
              supporting={[
                bytes(b.archive_size),
                b.encryption ? t('volume.encrypted2') : t('volume.notEncrypted2'),
                b.destination === 's3' ? t('volume.inObjectStorage') : t('volume.onTheServer'),
                madeBy(b),
              ]
                .filter(Boolean)
                .join(' · ')}
            />
          ))}
        </div>
      ) : null}
    </Section>
  );
}
