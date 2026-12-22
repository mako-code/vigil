/**
 * One volume backup: its files, and what of them goes back.
 *
 *   the header   when it was made, the volume it is a backup of (a way to its Backups tab), and chips: encrypted or
 *                not, its size, where it is
 *   Files        the backup's folders as columns, the volume's own files' browser (each folder read as it is opened,
 *                from the backup's manifest: Core opens an encrypted one with the backup key); a file in the last
 *                column with Choose and Download; the folder open chosen from the card's head
 *   Chosen       beside the files, so what is picked stays in view: what was chosen (each one can be left out again),
 *                where it goes (its own place, or a folder of the volume so nothing there is touched), and Restore.
 *                The plan is read first; files already there are replaced only once the person says so in the
 *                question that names them.
 *
 * Every call needs Manage on the server (opening a backup reads everything it holds); RestoreVolumeFiles's level is
 * Core's EXECUTIONS meta.
 */
import { cn } from '@/etro/lib/utils';
import { useEffect, useState } from 'react';
import { stampTime, type BackupFolderEntry } from '@vigil/shared';
import { Badge } from '@/etro/ui/badge';
import { Button, buttonVariants } from '@/etro/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { toast } from '@/etro/ui/toast';
import {
  ArchiveIcon,
  CloseIcon,
  CloudIcon,
  DatabaseIcon,
  DownloadIcon,
  FileTextIcon,
  FolderIcon,
  LinkIcon,
  LockIcon,
  MinusIcon,
  PlusIcon,
  ArchiveRestoreIcon,
  UnlockIcon,
} from '@/etro/ui/icons';
import { execute, read, errorText } from '../lib/api';
import { useRead } from '../lib/reads';
import { useResource } from '../lib/resource';
import { useLacksExecute } from '../lib/access';
import { A } from '../lib/router';
import { bytes, dateTime } from '../lib/format';
import { Columns, Page, ResourceHeader, Section, TabBody } from '../components/page';
import { useAsk } from '../components/AskFirst';
import { waitForRun } from '../components/run';
import { FaultNotice } from '../components/FaultNotice';
import { Notice } from '../components/Notice';
import { useWork } from '../components/use-work';
import { Why } from '../components/why';
import { Row } from './fleet-ui';
import { saidOfMore } from './volume/files';
import { ColumnBrowser, FolderTrail, useFolders, type ColNode } from './volume/columns';
import { Choice, backupKey } from './volume/backups';
import { t } from '../i18n';

interface Plan {
  files: number;
  dirs: number;
  links: number;
  bytes: number;
  existing: string[];
  existing_count: number;
  links_in_the_way: string[];
}

const kindIcon = (k: BackupFolderEntry['kind']) => (k === 'dir' ? FolderIcon : k === 'link' ? LinkIcon : FileTextIcon);
/** a path in a backup ('' is its top, 'a/b' below it) */
const at = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const parentIn = (x: string) => {
  const i = x.lastIndexOf('/');
  return i < 0 ? '' : x.slice(0, i);
};
const baseOf = (x: string) => x.slice(x.lastIndexOf('/') + 1);
/** what restoring into a folder of the volume may name: a path inside it, no "." or ".." */
const folderOk = (x: string) => /^[^/\0]+(\/[^/\0]+)*$/.test(x) && !x.split('/').some((p) => p === '.' || p === '..');

export function VolumeBackupPage({ server, volume, dest, stamp }: { server: string; volume: string; dest: string; stamp: string }) {
  const r = useResource('Server', server);
  const sid = r.full?.id ?? r.item?.id ?? server;
  const lacks = useLacksExecute();
  const id = `${dest}:${volume}/${stamp}`;
  const list = useRead(() => read('ListVolumeBackups', { server: sid, volume }), [sid, volume]);
  const b = list.value?.find((x) => x.id === id);
  const made = b?.created_at ?? stampTime(stamp);
  const title = made ? dateTime(made) : stamp;

  // its folders, read as they are opened ('' is the top)
  const [inAll, setInAll] = useState<number>();
  const f = useFolders<BackupFolderEntry>((dir) =>
    read('ListVolumeBackupFiles', { server: sid, backup: id, path: dir }).then((x) => {
      setInAll(x.total);
      saidOfMore(x.entries.length, x.here, dir || '/');
      return x.entries;
    }),
  );
  const top = f.dirs[''];

  const [path, setPath] = useState<string[]>([]);
  const entryAt = (x: string) => f.dirs[parentIn(x)]?.find((e) => e.name === baseOf(x));
  const known = path.join('\n');
  useEffect(() => {
    f.load('');
    for (const x of path) if (entryAt(x)?.kind === 'dir') f.load(x);
  }, [known, f.dirs]);

  const [picked, setPicked] = useState<string[]>([]);
  const isPicked = (x: string) => picked.includes(x);
  const inPicked = (x: string) => picked.some((q) => x === q || x.startsWith(`${q}/`));
  const toggle = (x: string) =>
    setPicked(isPicked(x) ? picked.filter((q) => q !== x) : [...picked.filter((q) => !q.startsWith(`${x}/`)), x].sort());

  const build = (dir: string): ColNode[] =>
    (f.dirs[dir] ?? []).map((e) => {
      const x = at(dir, e.name);
      const what = e.kind === 'dir' ? String(e.count ?? '') : e.kind === 'file' ? bytes(e.size) : t('volume.entryKind', { kind: e.kind });
      return {
        id: x,
        label: e.name,
        icon: kindIcon(e.kind),
        meta: [inPicked(x) ? t('volume.chosenMark') : '', what].filter(Boolean).join(' · '),
        kids: e.kind === 'dir' ? (f.dirs[x] ? build(x) : null) : undefined,
      };
    });
  /** the folder the browser is in (the chosen one, or the one the chosen file is in) */
  const last = path[path.length - 1];
  const here = !last ? '' : entryAt(last)?.kind === 'dir' ? last : parentIn(last);
  const hereParts = here ? here.split('/') : [];
  const fileHref = (x: string) => `/volume-data/backup/file?${new URLSearchParams({ server: sid, id, path: x })}`;

  // where it goes
  const [where, setWhere] = useState<'place' | 'folder'>('place');
  const [folder, setFolder] = useState(`restored-${stamp}`);
  const into = where === 'folder' ? folder.trim().replace(/^\/+|\/+$/g, '') : '';
  const intoOk = where === 'place' || folderOk(into);
  const { ask, Asking } = useAsk();
  const work = useWork();
  const mayRestore = !lacks('RestoreVolumeFiles', { server: sid, backup: id, paths: [] });

  const run = async (overwrite: boolean) => {
    const res = await work.run(async () => {
      const u = await execute('RestoreVolumeFiles', { server: sid, backup: id, paths: picked, into, overwrite });
      await waitForRun(u.id);
    });
    if (res.ok) {
      toast.success(t('volume.restoredTIntoVolumeV', { t: t('count.path', { n: picked.length }), volume, v: into ? `/${into}` : '' }));
      setPicked([]);
    } else toast.error(t('volume.theFilesWereNotRestored'), { description: errorText(res.error) || t('volume.openActivityToSeeWhy') });
  };
  const restore = async () => {
    if (work.working) return;
    let plan: Plan;
    try {
      plan = await read('PlanVolumeBackupFiles', { server: sid, backup: id, paths: picked, into });
    } catch (e) {
      toast.error(t('volume.theRestoreDidNotStart'), { description: errorText(e) });
      return;
    }
    if (plan.links_in_the_way.length) {
      toast.error(t('volume.aLinkIsInThe'), {
        description: t('volume.joinInVolumeIsA', { join: plan.links_in_the_way.slice(0, 3).join(', '), volume }),
      });
      return;
    }
    if (plan.existing_count) {
      const ok = await ask({
        title: t('volume.replaceExistingCountOtherFiles', { existing_count: plan.existing_count }),
        body: t('volume.replaceExisting', {
          n: plan.existing_count,
          where: `${volume}${into ? `/${into}` : ''}`,
          names: plan.existing.slice(0, 5).join(', '),
          more: Math.max(0, plan.existing_count - 5),
          made: dateTime(made),
        }),
        confirm: plan.existing_count === 1 ? t('volume.replaceIt') : t('volume.replaceThem'),
        danger: true,
      });
      if (!ok) return;
      return run(true);
    }
    return run(false);
  };

  const chips = b ? (
    <>
      <Badge variant="outline" title={b.encryption ? t('volume.encryptedWithTheBackupKey', { key_id: b.encryption.key_id }) : undefined}>
        {b.encryption ? <LockIcon aria-hidden="true" /> : <UnlockIcon aria-hidden="true" />}
        {b.encryption ? t('volume.encrypted') : t('volume.notEncrypted')}
      </Badge>
      <Badge variant="outline">
        <DatabaseIcon aria-hidden="true" />
        {bytes(b.archive_size)}
      </Badge>
      <Badge variant="outline">
        {b.destination === 's3' ? <CloudIcon aria-hidden="true" /> : <FolderIcon aria-hidden="true" />}
        {b.destination === 's3' ? t('volume.inS3') : t('volume.inTheServerSFolder')}
      </Badge>
    </>
  ) : null;
  const facts = (
    <A
      href={`/volumes/${encodeURIComponent(sid)}/${encodeURIComponent(volume)}?tab=backups`}
      morph={false}
      className="underline-offset-2 hover:underline"
    >
      {t('volume.backupOfVolume', { volume })}
    </A>
  );

  const why = !here ? t('volume.openAFolderFirst') : undefined;
  const files = (
    <Section
      title={t('volume.files')}
      description={
        top
          ? t('volume.tAtTheTopV', {
              t: t('count.item', { n: top.length }),
              v: inAll ? t('volume.entriesInAll', { entries: inAll }) : '',
            })
          : f.faults['']
            ? undefined
            : t('volume.reading')
      }
      actions={
        mayRestore ? (
          <Why why={why}>
            <Button variant="outline" size="sm" onClick={() => here && toggle(here)}>
              {here && isPicked(here) ? <MinusIcon aria-hidden="true" /> : <PlusIcon aria-hidden="true" />}
              {!here
                ? t('volume.chooseAFolder')
                : isPicked(here)
                  ? t('volume.leaveOutPop', { pop: baseOf(here) })
                  : t('volume.choosePop', { pop: baseOf(here) })}
            </Button>
          </Why>
        ) : undefined
      }
      flush
    >
      <div className="grid min-w-0 gap-3 px-5 py-3">
        <FolderTrail label={t('volume.whereInTheBackup')} top={volume} parts={hereParts} onGo={(depth) => setPath(path.slice(0, depth))} />
        {Object.entries(f.faults).map(([dir, fault]) => (
          <FaultNotice key={dir} of={{ fault, refetch: () => f.load(dir, true) }} />
        ))}
        {top ? (
          <ColumnBrowser
            label={t('volume.filesInTheBackupOf', { volume })}
            root={build('')}
            path={path}
            onPath={setPath}
            preview={(n) => {
              const e = entryAt(n.id);
              return (
                <div className="grid min-w-0 content-start gap-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="inline-flex min-w-0 items-center gap-2 font-medium">
                      <n.icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{n.label}</span>
                    </span>
                    <span className="text-meta text-muted-foreground tabular-nums">{n.meta}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {mayRestore ? (
                      <Why why={!isPicked(n.id) && inPicked(n.id) ? t('volume.itsFolderIsChosen') : undefined}>
                        <Button
                          variant={isPicked(n.id) ? 'ghost' : 'outline'}
                          size="sm"
                          onClick={() => !(!isPicked(n.id) && inPicked(n.id)) && toggle(n.id)}
                        >
                          {isPicked(n.id) ? <MinusIcon aria-hidden="true" /> : <PlusIcon aria-hidden="true" />}
                          {isPicked(n.id) ? t('volume.leaveOut') : inPicked(n.id) ? t('volume.itsFolderIsChosen') : t('volume.choose')}
                        </Button>
                      </Why>
                    ) : null}
                    {e?.kind === 'file' ? (
                      <a
                        href={fileHref(n.id)}
                        download=""
                        aria-label={t('volume.downloadLabelFromTheBackup', { label: n.label })}
                        className={buttonVariants({ variant: 'ghost', size: 'sm' })}
                      >
                        <DownloadIcon aria-hidden="true" />
                        {t('volume.download')}
                      </a>
                    ) : null}
                  </div>
                </div>
              );
            }}
          />
        ) : f.faults[''] ? null : (
          <p role="status" className="py-6 text-center text-ui text-muted-foreground">
            {t('volume.openingTheBackup')}
          </p>
        )}
      </div>
    </Section>
  );

  const chosen = (
    <Section
      title={t('volume.toRestore')}
      description={
        picked.length ? t('volume.tChosen', { t: t('count.path', { n: picked.length }) }) : t('volume.nothingChosenYetChooseFiles')
      }
      flush
    >
      {picked.length ? (
        <div role="list" aria-label={t('volume.chosenToRestore')} className="grid gap-px p-1.5">
          {picked.map((x) => {
            const I = entryAt(x)?.kind === 'dir' ? FolderIcon : FileTextIcon;
            return (
              <Row
                key={x}
                dense
                lead={<I aria-hidden="true" className="size-4 text-muted-foreground" />}
                headline={<span className="font-mono">{x}</span>}
                title={x}
                actions={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('volume.leaveOutX', { x })}
                    title={t('volume.leaveOutX', { x })}
                    onClick={() => toggle(x)}
                  >
                    <CloseIcon aria-hidden="true" />
                  </Button>
                }
              />
            );
          })}
        </div>
      ) : null}
      {mayRestore ? (
        // the head's rule already sits over it when nothing is chosen: its own rule only parts it from the chosen list
        <div className={cn('grid min-w-0 gap-3 px-5 py-4', picked.length > 0 && 'border-t border-border')}>
          <Choice label={t('volume.whereTheyGo')}>
            <SegmentedControl
              size="sm"
              aria-label={t('volume.whereTheyGo')}
              value={where}
              onValueChange={(v) => setWhere(v as 'place' | 'folder')}
            >
              <SegmentedControlItem value="place">{t('volume.theirOwnPlace')}</SegmentedControlItem>
              <SegmentedControlItem value="folder">{t('volume.aFolderInTheVolume')}</SegmentedControlItem>
            </SegmentedControl>
          </Choice>
          {where === 'folder' ? (
            <Field invalid={!intoOk}>
              <FieldLabel>{t('volume.folderInTheVolume')}</FieldLabel>
              <Input
                value={folder}
                onValueChange={(v) => setFolder(String(v))}
                className="font-mono"
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
              />
              {intoOk ? (
                <FieldDescription>{t('volume.eachOneUnderVolumeInto', { volume, into: into || '…' })}</FieldDescription>
              ) : (
                <FieldError match>{t('volume.aFolderInsideTheVolume')}</FieldError>
              )}
            </Field>
          ) : null}
          <p className="text-ui text-muted-foreground">
            {where === 'place' ? t('volume.eachOneBackWhereIt') : t('volume.nothingAlreadyInTheVolume')}
          </p>
          <span>
            <Why why={!picked.length ? t('volume.nothingChosenYetChooseFiles') : !intoOk ? t('volume.aFolderInsideTheVolume') : undefined}>
              <Button working={work.working} seal={work.seal} onClick={() => picked.length && intoOk && void restore()}>
                <ArchiveRestoreIcon aria-hidden="true" />
                {work.working ? t('work.restoring') : work.status === 'done' ? t('volume.restored') : t('volume.restore')}
              </Button>
            </Why>
          </span>
        </div>
      ) : null}
    </Section>
  );

  return (
    <Page kind="resource">
      <ResourceHeader
        morphKey={backupKey(id)}
        title={
          <span className="inline-flex max-w-full min-w-0 items-center gap-2.5">
            <ArchiveIcon aria-hidden="true" className="size-6 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate">{title}</span>
          </span>
        }
        titleText={title}
        chips={chips}
        facts={facts}
      />
      <TabBody tab="files">
        <div className="grid min-w-0 gap-5">
          <FaultNotice of={list} />
          {list.value && !b ? <Notice>{t('volume.thereIsNoSuchBackup')}</Notice> : null}
          <Columns main={files} side={chosen} />
        </div>
      </TabBody>
      <Asking />
    </Page>
  );
}
