/**
 * A volume's backups, on its page: the list (each backup's time, size, whether it is encrypted, where it is, who or
 * which rule made it; with Manage on the server the row opens the backup's files, and Restore, Download and Delete sit
 * at its end), how the volume is backed up on a schedule (the server's rules that cover it, and where backups go), and
 * the two dialogs that run: Back up (where to, and whether to stop the containers that use it) and Restore (over this
 * volume, saying what goes, or into a new one). Backing up reads everything in a volume and restoring replaces it: both
 * need Manage on the server (their level is Core's EXECUTIONS meta, read by ExecButton).
 */
import { useState, type ReactNode } from 'react';
import { ruleVolumes, type VolumeBackup, type VolumeBackupRule, type VolumeBackupSettings } from '@vigil/shared';
import { Button, buttonVariants } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Switch } from '@/etro/ui/switch';
import { toast } from '@/etro/ui/toast';
import { AlertIcon, ArchiveIcon, CalendarClockIcon, DownloadIcon, FolderIcon, ArchiveRestoreIcon, TrashIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read, write, errorText } from '../../lib/api';
import { useRead, type Read } from '../../lib/reads';
import { A } from '../../lib/router';
import { ago, bytes, dateTime } from '../../lib/format';
import { Section } from '../../components/page';
import { ExecButton, waitForRun } from '../../components/run';
import { useAsk } from '../../components/AskFirst';
import { FaultNotice } from '../../components/FaultNotice';
import { ListNote, Row } from '../fleet-ui';
import { fmt, t } from '../../i18n';

export type Backup = VolumeBackup;
/** a container that mounts the volume, as GetVolumeUsage answers it */
export interface Mounter {
  name: string;
  state: string;
  mounts: { destination: string; rw: boolean }[];
  owner?: { type: string; id: string; name: string };
}

export const whereWords = (d: 'local' | 's3') => (d === 's3' ? 'S3' : t('volume.thisServerSFolder'));
/** who made it, in a few words: a rule, or a person */
export const madeBy = (b: Pick<Backup, 'rule' | 'by'>) => (b.rule ? t('volume.onASchedule2') : b.by ? t('volume.byBy2', { by: b.by }) : '');
export const newestFirst = (xs: Backup[] | undefined) => [...(xs ?? [])].sort((a, b) => b.created_at - a.created_at);

/** a backup's page, from its id (`local:data/20261123T030000Z-ab12`) */
const backupHref = (server: string, id: string) => {
  const m = /^(local|s3):([^/]+)\/(.+)$/.exec(id);
  return m ? `/volumes/${encodeURIComponent(server)}/${encodeURIComponent(m[2]!)}/backups/${m[1]}/${m[3]}` : '#';
};
/** the morph key a backup's row and its page's header share */
export const backupKey = (id: string) => `vbk:${id}`;

/** The backups, newest first; the row opens its files (Manage), Restore, Download and Delete at its end (Manage). */
export function BackupsList(p: {
  server: string;
  volume: string;
  list: Read<Backup[]>;
  users: Mounter[];
  /** the volume's size now, when known: a restore over it says what goes */
  size?: number;
  canWrite: boolean;
  onBackUp?: () => void;
}) {
  const { ask, Asking } = useAsk();
  const [restoring, setRestoring] = useState<Backup | null>(null);
  const all = newestFirst(p.list.value);
  const total = all.reduce((n, b) => n + b.archive_size, 0);
  const del = async (b: Backup) => {
    const ok = await ask({
      title: t('volume.deleteThisBackup'),
      body: t('volume.theCopyOfVolumeFrom', {
        volume: p.volume,
        dateTime: dateTime(b.created_at),
        bytes: bytes(b.archive_size),
        dest: b.destination,
      }),
      confirm: t('volume.deleteBackup'),
      danger: true,
    });
    if (!ok) return;
    try {
      await write('DeleteVolumeBackup', { server: p.server, backup: b.id });
      toast.success(t('volume.backupDeleted'), { description: `${p.volume}, ${dateTime(b.created_at)}` });
      p.list.refetch();
    } catch (e) {
      toast.error(t('volume.theBackupWasNotDeleted'), { description: errorText(e) });
    }
  };
  return (
    <Section
      title={t('volume.backups')}
      description={
        p.list.value ? (all.length ? `${t('count.backup', { n: all.length })} · ${bytes(total)}` : t('volume.noneYet')) : undefined
      }
      flush
    >
      <FaultNotice of={p.list} />
      {all.length ? (
        <div role="list" aria-label={t('volume.backupsOfVolume', { volume: p.volume })} className="grid gap-px p-1.5">
          {all.map((b, i) => (
            <Row
              key={b.id}
              title={b.id}
              href={p.canWrite ? backupHref(p.server, b.id) : undefined}
              morphKey={p.canWrite ? backupKey(b.id) : undefined}
              lead={
                <span
                  className={cn(
                    'grid size-9 place-items-center rounded-lg',
                    i === 0 ? 'bg-muted text-foreground' : 'bg-muted/50 text-muted-foreground',
                  )}
                >
                  <ArchiveIcon aria-hidden="true" className="size-4" />
                </span>
              }
              headline={
                // (plain inline text, so the row's ellipsis stands in for what a narrow card cuts off)
                <>
                  {dateTime(b.created_at)}
                  <span className="ms-2 text-meta font-normal text-muted-foreground">{ago(b.created_at)}</span>
                </>
              }
              supporting={[
                bytes(b.archive_size),
                b.encryption ? t('volume.encrypted2') : t('volume.notEncrypted2'),
                whereWords(b.destination),
                madeBy(b),
                b.stopped?.length ? t('volume.tStoppedWhileCopied', { t: t('count.container', { n: b.stopped.length }) }) : '',
              ]
                .filter(Boolean)
                .join(' · ')}
              actions={
                p.canWrite ? (
                  <>
                    <Button variant="ghost" size="xs" onClick={() => setRestoring(b)}>
                      <ArchiveRestoreIcon aria-hidden="true" />
                      <span className="max-sm:sr-only">{t('volume.restore2')}</span>
                    </Button>
                    <a
                      href={`/volume-data/backup/download?${new URLSearchParams({ server: p.server, id: b.id })}`}
                      download=""
                      aria-label={t('volume.downloadTheBackupOfDatetime', { dateTime: dateTime(b.created_at) })}
                      className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}
                    >
                      <DownloadIcon aria-hidden="true" />
                      <span className="max-sm:sr-only">{t('volume.download')}</span>
                    </a>
                    {/* the row's height, as Restore and Download beside it: Etro has no icon-only button that small */}
                    <Button
                      variant="ghost"
                      size="xs"
                      className="aspect-square px-0"
                      aria-label={t('volume.deleteTheBackupOfDatetime', { dateTime: dateTime(b.created_at) })}
                      title={t('volume.deleteTheBackupOfDatetime', { dateTime: dateTime(b.created_at) })}
                      onClick={() => void del(b)}
                    >
                      <TrashIcon aria-hidden="true" />
                    </Button>
                  </>
                ) : undefined
              }
            />
          ))}
        </div>
      ) : p.list.value ? (
        <div className="grid gap-3 px-5 py-4">
          <p className="max-w-[80ch] text-ui text-muted-foreground">{t('volume.aBackupIsACompressed')}</p>
          {p.onBackUp ? (
            <span>
              <Button variant="outline" size="sm" onClick={p.onBackUp}>
                <ArchiveIcon aria-hidden="true" />
                {t('volume.backItUp')}
              </Button>
            </span>
          ) : null}
        </div>
      ) : p.list.fault ? null : (
        <ListNote>
          <span role="status">{t('volume.readingBackups')}</span>
        </ListNote>
      )}
      <RestoreDialog
        backup={restoring}
        server={p.server}
        volume={p.volume}
        size={p.size}
        running={p.users.filter((c) => c.state === 'running')}
        onClose={() => setRestoring(null)}
        onDone={p.list.refetch}
      />
      <Asking />
    </Section>
  );
}

/** what a rule keeps, as the server's rules say it ("keeps the last 7 and any younger than 30 days") */
export const keepWords = (r: Pick<VolumeBackupRule, 'keep_last' | 'keep_days'>) =>
  r.keep_last && r.keep_days
    ? t('volume.keepsTheLastKeepLast', { keep_last: r.keep_last, t: t('count.day', { n: r.keep_days }) })
    : r.keep_last
      ? t('volume.keepsTheLastKeepLast2', { keep_last: r.keep_last })
      : r.keep_days
        ? t('volume.keepsT', { t: t('count.day', { n: r.keep_days }) })
        : t('volume.keepsEveryCopy');
/** what a rule keeps, as a volume's plan says it ("the last 7, 30 days") */
const planKeep = (r: Pick<VolumeBackupRule, 'keep_last' | 'keep_days'>) =>
  [r.keep_last ? t('volume.theLastKeepLast', { keep_last: r.keep_last }) : '', r.keep_days ? t('count.day', { n: r.keep_days }) : '']
    .filter(Boolean)
    .join(', ') || t('volume.everyBackup');

/**
 * How the volume is backed up on a schedule, on its Backups tab: the server's rules that cover it (each its schedule,
 * when it next runs, what it keeps and where), and where backups go (this server's folder, S3). A volume no rule covers
 * says so, with the way to its server's rules.
 */
export function BackupPlan(p: { server: string; volume: string; settings: Read<VolumeBackupSettings> }) {
  const s = p.settings.value;
  const rules = (s?.rules ?? []).filter((r) => r.enabled && ruleVolumes(r, [p.volume]).length > 0);
  return (
    <Section
      title={t('volume.onASchedule')}
      description={s && rules.length ? t('volume.tTakeIt', { n: rules.length }) : undefined}
      actions={
        <A href={`/servers/${p.server}?tab=settings`} morph={false} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
          {t('volume.itsServerSRules')}
        </A>
      }
      flush
    >
      <FaultNotice of={p.settings} />
      {s ? (
        <div role="list" className="grid gap-px p-1.5">
          {rules.length ? (
            rules.map((r) => (
              <Row
                key={r.id}
                lead={
                  <span
                    className={cn(
                      'grid size-8 place-items-center rounded-lg',
                      r.schedule_error ? 'bg-warning/14 text-warning-text' : 'bg-muted text-foreground',
                    )}
                  >
                    <CalendarClockIcon aria-hidden="true" className="size-4" />
                  </span>
                }
                headline={r.schedule}
                supporting={
                  <>
                    {r.schedule_error ??
                      (r.next_run
                        ? t('volume.nextAgoDatetime', { ago: ago(r.next_run), dateTime: dateTime(r.next_run) })
                        : t('volume.notScheduledYet'))}{' '}
                    {t('volume.keepsWhat', { what: planKeep(r) })} · {whereWords(r.destination)}
                    {r.stop_containers ? ` ${t('volume.stopsItsContainersWhileCopying')}` : ''}
                  </>
                }
              />
            ))
          ) : (
            <p className="px-3.5 py-2.5 text-ui text-muted-foreground">{t('volume.noRuleBacksVolumeUp', { volume: p.volume })}</p>
          )}
          <Row
            lead={
              <span className="grid size-8 place-items-center rounded-lg bg-muted/50 text-muted-foreground">
                <FolderIcon aria-hidden="true" className="size-4" />
              </span>
            }
            headline={t('volume.whereBackupsGo')}
            supporting={
              <>
                {s.dir ? t('volume.thisServerSFolderDir', { dir: s.dir }) : whereWords('local')}{' '}
                {s.s3 ? t('volume.orS3BucketV', { bucket: s.s3.bucket, v: s.s3.prefix ? `/${s.s3.prefix}` : '' }) : t('volume.noS3Set')}
              </>
            }
          />
        </div>
      ) : p.settings.fault ? null : (
        <ListNote>
          <span role="status">{t('volume.readingItsServerSRules')}</span>
        </ListNote>
      )}
    </Section>
  );
}

/** A switch with its words beside it (a dialog's choice). */
export function SwitchLine(p: { label: string; description?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start justify-between gap-4">
      <span className="grid gap-0.5">
        <span className="text-ui font-medium">{p.label}</span>
        {p.description ? <span className="text-meta text-muted-foreground">{p.description}</span> : null}
      </span>
      <Switch checked={p.checked} onCheckedChange={p.onChange} aria-label={p.label} />
    </label>
  );
}

/**
 * One choice from a few under its heading: the segmented control names itself (`aria-label`), so the heading is not a
 * form label that would name each of its options.
 */
export function Choice(p: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-2">
      <span className="text-ui font-medium">{p.label}</span>
      {p.children}
    </div>
  );
}

/** a warning said in a dialog, with its mark */
function Warn(p: { children: string }) {
  return (
    <p role="note" className="flex items-start gap-2 rounded-md bg-warning/14 px-3 py-2 text-ui text-foreground">
      <AlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning-text" />
      <span>{p.children}</span>
    </p>
  );
}

/** Back up now: where to (this server's folder, or S3 when set up), and whether to stop the containers that use it. */
export function BackUpDialog(p: {
  open: boolean;
  onClose: () => void;
  server: string;
  volume: string;
  users: Mounter[];
  onDone: () => void;
}) {
  const settings = useRead(() => read('GetVolumeBackupSettings', { server: p.server }), p.open ? [p.server] : null);
  const s = settings.value;
  const [dest, setDest] = useState<'local' | 's3'>('local');
  const [stop, setStop] = useState(false);
  const running = p.users.filter((c) => c.state === 'running');
  const to = dest === 's3' && s?.s3 ? 's3' : 'local';
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('volume.backUpVolume', { volume: p.volume })}</DialogTitle>
          <DialogDescription>
            {s?.encrypt === false ? t('volume.aGzippedCopyOfEvery') : t('volume.anEncryptedGzippedCopy')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          <FaultNotice of={settings} />
          <Choice label={t('volume.where')}>
            <SegmentedControl
              size="sm"
              aria-label={t('volume.whereTheBackupGoes')}
              value={to}
              onValueChange={(v) => setDest(v as 'local' | 's3')}
            >
              <SegmentedControlItem value="local">{t('volume.thisServerSFolder')}</SegmentedControlItem>
              <SegmentedControlItem value="s3" disabled={!s?.s3}>
                S3
              </SegmentedControlItem>
            </SegmentedControl>
            <p className="font-mono text-meta break-all text-muted-foreground">
              {to === 's3' && s?.s3 ? `s3://${s.s3.bucket}/${s.s3.prefix}` : (s?.dir ?? t('volume.aFolderOnThisServer'))}
            </p>
            {s && !s.s3 ? <p className="text-meta text-muted-foreground">{t('volume.s3IsNotSetUp')}</p> : null}
          </Choice>
          <div className="grid gap-2 rounded-lg border border-border p-3">
            <SwitchLine
              label={
                running.length
                  ? t('volume.stopRunningcountOtherRunningContainers', { runningCount: running.length })
                  : t('volume.stopTheContainersThatUse')
              }
              description={t('volume.liveLine')}
              checked={stop}
              onChange={setStop}
            />
          </div>
          {running.length && !stop ? (
            <Warn>{t('volume.namesRunningLive', { names: fmt().list(running.map((c) => c.name)), n: running.length })}</Warn>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('volume.cancel')}
          </Button>
          <ExecButton
            name="BackupVolume"
            params={{ server: p.server, volume: p.volume, destination: to, stop }}
            label={t('volume.backUp')}
            variant="default"
            size="default"
            icon={<ArchiveIcon aria-hidden="true" />}
            onStarted={(u) =>
              void waitForRun(u.id).then(() => {
                p.onDone();
                setTimeout(p.onClose, 700);
              }, p.onDone)
            }
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const VOLUME_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

/**
 * Restore a backup: over this volume (it says what goes: everything in it now, and stops the running containers that
 * use it when asked, which start again after), or into a new volume of a name of the person's.
 */
function RestoreDialog(p: {
  backup: Backup | null;
  server: string;
  volume: string;
  size?: number;
  running: Mounter[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [into, setInto] = useState<'same' | 'new'>('same');
  const [name, setName] = useState('');
  const [stop, setStop] = useState(false);
  // each opening starts over: over this volume, its containers left running
  const [was, setWas] = useState(p.backup);
  if (was !== p.backup) {
    setWas(p.backup);
    if (p.backup) {
      setInto('same');
      setName('');
      setStop(false);
    }
  }
  const fresh = name || `${p.volume}-restored`;
  const nameOk = VOLUME_NAME.test(fresh);
  const blocked = into === 'same' && p.running.length > 0 && !stop;
  const b = p.backup;
  return (
    <Dialog open={!!b} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('volume.restoreABackup')}</DialogTitle>
          <DialogDescription>
            {b
              ? t('volume.theCopyOfVolumeFrom2', { volume: p.volume, dateTime: dateTime(b.created_at), bytes: bytes(b.archive_size) })
              : ''}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          <SegmentedControl size="sm" aria-label={t('volume.restoreInto')} value={into} onValueChange={(v) => setInto(v as 'same' | 'new')}>
            <SegmentedControlItem value="same">{t('volume.thisVolume')}</SegmentedControlItem>
            <SegmentedControlItem value="new">{t('volume.aNewVolume')}</SegmentedControlItem>
          </SegmentedControl>
          {into === 'same' ? (
            <>
              <Warn>
                {p.size !== undefined && p.size >= 0
                  ? t('volume.everythingInReplacedBytes', { volume: p.volume, bytes: bytes(p.size) })
                  : t('volume.everythingInReplaced', { volume: p.volume })}
              </Warn>
              {p.running.length ? (
                <div className="grid gap-2 rounded-lg border border-border p-3">
                  <SwitchLine
                    label={t('volume.stopRunningcountOtherRunningContainers2', { runningCount: p.running.length })}
                    description={t('volume.usersRestart', { n: p.running.length, names: fmt().list(p.running.map((c) => c.name)) })}
                    checked={stop}
                    onChange={setStop}
                  />
                </div>
              ) : null}
            </>
          ) : (
            <Field invalid={!nameOk}>
              <FieldLabel>{t('volume.newVolume')}</FieldLabel>
              <Input
                value={name}
                onValueChange={(v) => setName(String(v))}
                placeholder={t('volume.volumeRestored', { volume: p.volume })}
                className="font-mono"
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
              />
              {nameOk ? null : <FieldError match>{t('volume.aNameHasLettersDigits')}</FieldError>}
            </Field>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('volume.cancel')}
          </Button>
          <ExecButton
            name="RestoreVolume"
            params={
              into === 'same'
                ? { server: p.server, backup: b?.id ?? '', stop }
                : { server: p.server, backup: b?.id ?? '', target: fresh, new: true }
            }
            label={into === 'same' ? t('volume.replaceVolume', { volume: p.volume }) : t('volume.restoreIntoFresh', { fresh })}
            variant={into === 'same' ? 'destructive' : 'default'}
            size="default"
            icon={<ArchiveRestoreIcon aria-hidden="true" />}
            disabled={blocked || (into === 'new' && !nameOk)}
            why={blocked ? t('volume.stopThemOrRestoreIntoANew') : t('volume.aNameHasLettersDigits')}
            onStarted={(u) => {
              const made = b ? dateTime(b.created_at) : '';
              void waitForRun(u.id).then(
                () => {
                  toast.success(
                    into === 'same' ? t('volume.volumeIsRestored', { volume: p.volume }) : t('volume.restoredIntoFresh', { fresh }),
                    {
                      description: made,
                    },
                  );
                  p.onDone();
                  setTimeout(p.onClose, 700);
                },
                () => {},
              );
            }}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
