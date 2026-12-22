/**
 * Settings › Backups: Core's database backups, on one page. Back up now (and every backup goes to S3 too when it is set
 * up); over the page, the backup key's notice until a copy is taken, and a restore waiting for Core's next start with
 * Take it back; then the work: the copies kept on Core's disk (a backup has no page: it opens under its row, its file,
 * when, its size, its key, S3, and Restore, asked first with what goes) and the latest backups and restores; beside it
 * what the backups are: encryption and the backup key (BackupKey.tsx), S3, and where the copies are. A restore never
 * touches the running database: Core keeps a copy of it, stages the backup, and swaps it in when it next starts.
 * Admins only, as every call it makes. A backup made elsewhere (a workflow, the API) shows up when it finishes.
 */
import { useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { toast } from '@/etro/ui/toast';
import { ArchiveIcon, ArchiveRestoreIcon, CloudOffIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { type ReadResult, execute, read, write, ApprovalWaits, errorText } from '../../lib/api';
import { useLacksExecute } from '../../lib/access';
import { useRead, type Read } from '../../lib/reads';
import { asksToSignInAgain } from '../../lib/sign-in-again';
import { useUser } from '../../lib/store';
import { ago, bytes, dateTime, opWords } from '../../lib/format';
import { Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { Notice } from '../../components/Notice';
import { Mono } from '../../components/app-parts';
import { SignInAgain } from '../../components/SignInAgain';
import { runEndToast, waitForRun } from '../../components/run';
import { SecretsUnlock } from '../../components/SecretsLock';
import { useWork } from '../../components/use-work';
import { Why } from '../../components/why';
import {
  AdminOnly,
  CodeBlock,
  ItemTable,
  LatestChanges,
  NameCell,
  SettingsPage,
  Tile,
  useChoice,
  useOnFinished,
  useSettingsFact,
} from './kit';
import { EncryptionSection, encryptionWords, keyIdWords, keyNotice, ShownKey, SideFacts, useBackupKey } from './BackupKey';
import { hasKey, Reauth, type Proof } from '../profile/parts';
import { t } from '../../i18n';

type Backup = ReadResult<'ListCoreBackups'>[number];
type Status = ReadResult<'GetCoreBackupStatus'>;

const RUNS = ['BackupCoreDatabase', 'RestoreCoreDatabase', 'CancelRestoreCoreDatabase'];
/** how far back Core counts Activity (GetActivityCounts): an older backup's count is the last 31 days' */
const COUNT_DAYS = 31;

export function BackupsPage() {
  return (
    <AdminOnly title={t('settings.backups')}>
      <Backups />
    </AdminOnly>
  );
}

function Backups() {
  const backups = useRead(() => read('ListCoreBackups'), [], { fallback: [] });
  const status = useRead(() => read('GetCoreBackupStatus'), []);
  const key = useBackupKey();
  const refresh = () => {
    backups.refetch();
    status.refetch();
    key.r.refetch();
  };
  // a backup made elsewhere (a schedule, a workflow, the API) shows up here when it finishes
  useOnFinished(['BackupCoreDatabase', 'RestoreCoreDatabase'], refresh);
  // the sidebar's count follows the list
  useSettingsFact('backups', backups.fault ? undefined : backups.value?.length);
  const pending = status.value?.pending_restore;
  const notices = [keyNotice(key), pending ? <PendingRestore key="pending" pending={pending} onChanged={refresh} /> : null].filter(Boolean);
  return (
    <SettingsPage
      title={t('settings.backups')}
      description={t('settings.aBackupHoldsEverythingCore')}
      actions={<BackUpNow onDone={refresh} />}
      notices={notices.length ? notices : undefined}
      side={
        <>
          <EncryptionSection k={key} onKeysChanged={backups.refetch} />
          <S3Section status={status} />
          <WhereSection status={status} />
        </>
      }
    >
      <BackupList backups={backups} status={status} onRestored={refresh} />
      <LatestChanges title={t('settings.backupsAndRestores')} match={{ ops: RUNS }} empty={t('settings.noneYetBackUpNow')} />
      <ShownKey k={key} />
      <SecretsUnlock />
      {/* a restore by an account with no password and no code asks for a fresh sign-in here */}
      <SignInAgain />
    </SettingsPage>
  );
}

/** The header's one filled button: a backup now, its words following the run (Backing up, then Backed up). */
function BackUpNow({ onDone }: { onDone: () => void }) {
  const lacks = useLacksExecute();
  const w = useWork();
  if (lacks('BackupCoreDatabase', {})) return null;
  const go = () =>
    void w
      .run(
        async () => {
          let id: string;
          try {
            id = (await execute('BackupCoreDatabase', {})).id;
          } catch (e) {
            if (!(e instanceof ApprovalWaits))
              toast.error(t('app.opwordsVDidnTStart', { opWords: opWords('BackupCoreDatabase'), name: 'none' }), {
                description: errorText(e),
              });
            throw e;
          }
          try {
            await waitForRun(id);
          } catch (e) {
            runEndToast('BackupCoreDatabase', e);
            throw e;
          }
        },
        (e) => e instanceof ApprovalWaits,
      )
      .finally(onDone);
  return (
    <Button working={w.working} seal={w.seal} onClick={() => !w.working && go()}>
      <ArchiveIcon aria-hidden="true" />
      {w.status === 'working' ? t('settings.backingUp') : w.status === 'done' ? t('settings.backedUp') : t('settings.backUpNow')}
    </Button>
  );
}

/** A restore staged: it replaces the database when Core next starts, until someone takes it back. */
function PendingRestore({ pending, onChanged }: { pending: NonNullable<Status['pending_restore']>; onChanged: () => void }) {
  const w = useWork();
  const takeBack = () =>
    void w
      .run(async () => {
        await write('CancelRestoreCoreDatabase', {});
        toast.success(t('settings.theRestoreIsTakenBack'), { timeout: 1600 });
      })
      .then((r) => {
        if (!r.ok && !(r.error instanceof ApprovalWaits))
          toast.error(t('settings.thatDidNotGoThrough'), { description: errorText(r.error) });
        onChanged();
      });
  return (
    <Notice
      icon={ArchiveRestoreIcon}
      tone="warn"
      action={
        <Button variant="outline" size="sm" working={w.working} seal={w.seal} onClick={() => !w.working && takeBack()}>
          {t('settings.takeItBack')}
        </Button>
      }
    >
      <span className="grid gap-1">
        <span className="font-medium">{t('settings.restartCoreToFinishThe')}</span>
        <span>
          {t('settings.replacesTheDatabaseWhenCore', {
            file: pending.file,
            by: pending.staged_by || t('settings.anAdmin'),
            ago: ago(pending.staged_at),
          })}
        </span>
      </span>
    </Notice>
  );
}

// ---------------------------------------------------------------- the backups on Core's disk

const s3Word = (b: Backup) => (!b.s3 ? t('settings.notSentToS3') : b.s3.ok ? t('settings.inS32') : t('settings.s3UploadFailed'));

function BackupList({ backups, status, onRestored }: { backups: Read<Backup[]>; status: Read<Status>; onRestored: () => void }) {
  const choice = useChoice();
  // newest first, by when each was written (Core lists them by name)
  const rows = [...(backups.value ?? [])].sort((a, b) => b.ts - a.ts);
  const newest = rows[0];
  const keep = status.value?.keep ?? 14;
  // S3's column only where it says something: S3 is set up, or a backup went there before
  const s3 = !!status.value?.s3.enabled || rows.some((b) => b.s3);
  const pending = status.value?.pending_restore?.file;
  return (
    <ItemTable<Backup>
      label={t('settings.backups')}
      title={t('settings.onCoreSDisk')}
      facts={
        backups.fault && !rows.length
          ? undefined
          : rows.length
            ? t('settings.tTheNewestAgoThe', { t: t('count.backup', { n: rows.length }), ago: ago(newest!.ts), keep })
            : backups.value
              ? t('settings.noneYetBackUpNow')
              : undefined
      }
      columns={[
        { label: t('settings.made') },
        { label: t('settings.encrypted'), wide: true },
        { label: t('settings.size'), wide: true, num: true },
        ...(s3 ? [{ label: t('settings.inS3'), wide: true }] : []),
      ]}
      rows={rows}
      keyOf={(b) => b.file}
      choice={choice}
      of={backups}
      empty={backups.loading && !backups.value ? t('settings.readingBackups') : undefined}
      cells={(b) => [
        <NameCell
          lead={<Tile icon={ArchiveIcon} tone={b === newest ? 'mark' : undefined} />}
          name={dateTime(b.ts)}
          open={choice.open === b.file}
          onOpen={() => choice.toggle(b.file)}
          sub={
            // on a phone the other columns go: what they say comes under the date
            <span className="whitespace-normal">
              {ago(b.ts)}
              <span className="sm:hidden">
                {' · '}
                {encryptionWords(b)} · {bytes(b.size)}
                {s3 ? ` · ${s3Word(b)}` : ''}
              </span>
            </span>
          }
        />,
        <span className={cn(b.encrypted && b.key_here === false && 'text-warning-text')}>{encryptionWords(b, true)}</span>,
        bytes(b.size),
        ...(s3
          ? [
              <span className={cn(b.s3 && !b.s3.ok && 'text-destructive-text')}>
                {!b.s3 ? t('settings.notSent') : b.s3.ok ? t('settings.yes') : t('settings.s3UploadFailed')}
              </span>,
            ]
          : []),
      ]}
      opened={(b) => ({
        label: t('settings.theBackupOfDatetime', { dateTime: dateTime(b.ts) }),
        facts: [
          [
            t('settings.file'),
            <Mono copy={b.file} className="text-left">
              {b.file}
            </Mono>,
          ],
          [t('settings.made'), `${dateTime(b.ts)}, ${ago(b.ts)}`],
          [t('settings.size'), bytes(b.size)],
          [
            t('settings.encrypted'),
            b.encrypted
              ? t('settings.withTheBackupKeyJoin', { join: keyIdWords(b.key_id), here: b.key_here === false ? 'no' : 'yes' })
              : t('settings.noMadeBeforeEncryptionOr'),
          ],
          [
            t('settings.inS3'),
            b.s3 ? (
              b.s3.ok ? (
                <Mono>{b.s3.key ?? t('settings.yes')}</Mono>
              ) : (
                <span className="text-destructive-text">
                  {t('settings.noError', { error: b.s3.error ?? t('settings.theUploadFailed') })}
                </span>
              )
            ) : (
              t('settings.notSent')
            ),
          ],
          [t('settings.aRestore'), t('settings.waitsForCoreSNext', { dateTime: dateTime(b.ts) })],
        ],
        actions: <RestoreButton b={b} pending={pending} onDone={onRestored} />,
      })}
    />
  );
}

/**
 * Restore, asked first with what goes: everything changed since the backup, counted in Activity's runs and changes.
 * The same dialog asks the admin to confirm it is them (their password or a code: Core checks it before anything is
 * staged, so a wrong one is said in the dialog and nothing ran; an account with neither is asked to sign in again).
 * Core checks and stages the backup; the swap waits for Core's next start.
 */
function RestoreButton({ b, pending, onDone }: { b: Backup; pending: string | undefined; onDone: () => void }) {
  const lacks = useLacksExecute();
  const me = useUser();
  const w = useWork();
  const busy = useRef(false);
  /** the question, open: what goes, as counted when it was asked */
  const [asking, setAsking] = useState<{ lost: string } | null>(null);
  if (lacks('RestoreCoreDatabase', { file: b.file })) return null;
  const hasPassword = !!me?.has_password || !!me?.linked_logins?.Ldap;
  const hasTotp = !!me?.totp_enabled;
  const begin = async () => {
    if (pending || busy.current || asking) return;
    busy.current = true;
    try {
      setAsking({ lost: await lostSince(b.ts) });
    } finally {
      busy.current = false;
    }
  };
  /** staged once Core took the proof: then the run is followed on the button */
  const restore = async (proof: Proof) => {
    let id: string;
    try {
      id = (await execute('RestoreCoreDatabase', { file: b.file, ...proof })).id;
    } catch (e) {
      // no password and no code to give: asked to sign in again, in that dialog (the question closes for it)
      if (!asksToSignInAgain(e)) toast.error(t('settings.theRestoreDidNotStart'), { description: errorText(e) });
      return false;
    }
    void (async () => {
      const r = await w.run(
        async () => waitForRun(id),
        (e) => e instanceof ApprovalWaits,
      );
      if (r.ok)
        toast.warning(t('settings.restartCoreToFinishThe'), {
          description: t('settings.fileReplacesTheDatabaseWhen', { file: b.file }),
        });
      else if (!(r.error instanceof ApprovalWaits)) toast.error(t('settings.theRestoreDidNotStart'), { description: errorText(r.error) });
      onDone();
    })();
    return true;
  };
  return (
    <>
      <Why
        why={
          !pending || w.working ? undefined : pending === b.file ? t('settings.restoreStagedThisOne') : t('settings.restoreWaitsAlready')
        }
      >
        <Button variant="outline" size="sm" working={w.working} seal={w.seal} onClick={() => void begin()}>
          <ArchiveRestoreIcon aria-hidden="true" />
          {w.status === 'working' ? t('work.staging') : w.status === 'done' ? t('settings.staged') : t('settings.restore')}
        </Button>
      </Why>
      <Reauth
        open={!!asking}
        title={t('settings.restoreFile', { file: b.file })}
        body={[
          t('settings.coreChecksTheBackupKeeps', { dateTime: dateTime(b.ts) }),
          asking?.lost,
          hasPassword || hasTotp
            ? t('settings.restoreConfirmItIsYou', { ask: hasPassword && hasTotp ? 'either' : hasPassword ? 'password' : 'code' })
            : '',
        ]
          .filter(Boolean)
          .join(' ')}
        confirm={t('settings.restoreAtTheNextStart')}
        cancel={t('settings.keepTheDatabase')}
        hasPassword={hasPassword}
        passwordLabel={me?.linked_logins?.Ldap ? t('profile.yourDirectoryPassword') : undefined}
        hasTotp={hasTotp}
        hasKey={hasKey(me)}
        danger
        onClose={() => setAsking(null)}
        onConfirm={restore}
      />
    </>
  );
}

/**
 * What a restore to a backup made at `ts` takes away, counted: Activity's runs and changes since then. Best-effort: when
 * Core cannot count them the question still says that everything changed since then is lost.
 */
async function lostSince(ts: number): Promise<string> {
  const c = await read('GetActivityCounts', { from: ts, to: Date.now() }).catch(() => undefined);
  if (!c) return '';
  if (!c.runs.all && !c.changes.all) return t('settings.restoreLosesNothing');
  return t('settings.restoreLosesActivity', {
    older: Date.now() - ts > COUNT_DAYS * 86_400_000 ? 'yes' : 'no',
    runs: c.runs.all,
    changes: c.changes.all,
  });
}

// ---------------------------------------------------------------- what the backups are

function S3Section({ status }: { status: Read<Status> }) {
  const s3 = status.value?.s3;
  return (
    <Section
      title="S3" // i18n-ignore: the storage's name
      description={s3 ? (s3.enabled ? t('volume.bucketBucket', { bucket: s3.bucket }) : t('settings.s3NotSetUp')) : undefined}
    >
      {!s3 ? (
        <Unread status={status} />
      ) : s3.enabled ? (
        <SideFacts
          rows={[
            [t('settings.endpoint'), <Mono>{s3.endpoint}</Mono>],
            [t('settings.bucket'), <Mono>{s3.bucket}</Mono>],
            [t('settings.prefix'), s3.prefix ? <Mono>{s3.prefix}</Mono> : t('settings.none')],
            [t('settings.region'), s3.region],
            [
              t('settings.lastUpload'),
              s3.last_upload ? (
                s3.last_upload.ok ? (
                  <span title={s3.last_upload.file}>{t('settings.uploadedAgo', { ago: ago(s3.last_upload.ts) })}</span>
                ) : (
                  <span className="text-destructive-text">
                    {t('settings.failedAgoError', { ago: ago(s3.last_upload.ts), error: s3.last_upload.error ?? '' })}
                  </span>
                )
              ) : (
                t('settings.noneYet')
              ),
            ],
            [t('settings.s3Credentials'), t('settings.inCoreSEnvironmentNever')],
          ]}
        />
      ) : (
        <div className="grid gap-3">
          <span className="flex items-start gap-3">
            <Tile icon={CloudOffIcon} />
            <span className="grid min-w-0 gap-0.5">
              <span className="text-ui font-medium text-foreground">{t('settings.onlyOnCoreSDisk')}</span>
              <span className="text-meta text-muted-foreground">{t('settings.everyBackupCanAlsoGo')}</span>
            </span>
          </span>
          {/* each env line stays whole, as it is copied: a narrow card scrolls the block sideways (CodeBlock) */}
          <CodeBlock label={t('settings.s3Settings')}>{t('settings.vigilBackupS3BucketVigil')}</CodeBlock>
        </div>
      )}
    </Section>
  );
}

function WhereSection({ status }: { status: Read<Status> }) {
  const s = status.value;
  return (
    <Section title={t('settings.whereTheyAre')}>
      {!s ? (
        <Unread status={status} />
      ) : (
        <SideFacts
          rows={[
            [
              t('settings.folder'),
              <Mono copy={s.dir} className="text-left">
                {s.dir}
              </Mono>,
            ],
            [t('settings.kept'), t('settings.theLastKeepOlderOnes', { keep: s.keep })],
            [
              t('settings.lastRestore'),
              s.last_restore ? (
                <span className="grid gap-0.5">
                  <Mono>{s.last_restore.file}</Mono>
                  {s.last_restore.restored_at ? (
                    <span className="text-meta text-muted-foreground">{ago(s.last_restore.restored_at)}</span>
                  ) : null}
                </span>
              ) : (
                t('settings.never')
              ),
            ],
            [t('settings.aRestore'), t('settings.waitsForTheNextStart')],
          ]}
        />
      )}
    </Section>
  );
}

/** A section whose read has not answered: still reading, or failed (said in place, with Try again). */
function Unread({ status }: { status: Read<Status> }) {
  return status.fault ? (
    <FaultNotice of={status} />
  ) : (
    <p role="status" className="text-ui text-muted-foreground">
      {t('settings.reading')}
    </p>
  );
}
