/**
 * Settings › Backups, the backup key: whether new backups are encrypted (a switch, on by default, applied at once), the
 * key's fingerprint and when it was made, whether a copy was taken, the keys kept from before; Show the key (once, made
 * then when there is none), Create a new key (asked first; the new one shown at once) and Add a key (one from another
 * Core, pasted or read from its file). The key shown once is copied or downloaded, and "I saved it" closes it, as the
 * recovery key's dialog does. Seeing or making a key, adding one, or turning encryption off asks for the secrets
 * password first when one is set (Core asks the same proof).
 *
 *   const key = useBackupKey()             the key's state, read once and after each change, and the key shown once
 *   keyNotice(key)                          the notice over the page until a copy is taken (its Show the key)
 *   <EncryptionSection k={key} … />         the section: the switch, the key's facts, its actions
 *   <ShownKey k={key} />                    the key shown once
 */
import { useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { Checkbox } from '@/etro/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldError, FieldLabel } from '@/etro/ui/field';
import { Label } from '@/etro/ui/label';
import { Switch } from '@/etro/ui/switch';
import { Textarea } from '@/etro/ui/textarea';
import { toast } from '@/etro/ui/toast';
import { CopyIcon, DownloadIcon, FileUpIcon, KeyIcon, PlusIcon, RefreshIcon } from '@/etro/ui/icons';
import { read, write, ApprovalWaits, type ReadResult, type WriteResult, errorText } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { ago, dateTime, list } from '../../lib/format';
import { unlockSecrets } from '../../lib/secrets';
import { Facts, Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { Notice } from '../../components/Notice';
import { Mono } from '../../components/app-parts';
import { useAsk } from '../../components/AskFirst';
import { Why } from '../../components/why';
import { t } from '../../i18n';

type BackupKeyStatus = ReadResult<'GetBackupKey'>;
type Shown = WriteResult<'ShowBackupKey'>;

/** a key file's line that holds the key */
const KEY_LINE = 'VIGIL-BACKUP-KEY-1:';

/** The key's state for the page, and the key shown once, whichever button asked for it. */
export function useBackupKey() {
  const r = useRead(() => read('GetBackupKey'), []);
  const [shown, setShown] = useState<Shown | null>(null);
  /** take the copy of the key (made now when there is none): shown once */
  const show = async (from?: Element | null) => {
    if (!(await unlockSecrets(() => from ?? undefined))) return;
    try {
      setShown(await write('ShowBackupKey', {}));
    } catch (e) {
      if (!(e instanceof ApprovalWaits)) toast.error(t('settings.theKeyWasNotShown'), { description: errorText(e) });
    }
    r.refetch();
  };
  return { r, shown, setShown, show };
}
export type BackupKey = ReturnType<typeof useBackupKey>;

/** Over the page while new backups are encrypted and nobody took a copy of the key: take one now. */
export function keyNotice(k: BackupKey): ReactNode {
  const st = k.r.value;
  if (!st?.encrypt || st.key?.saved) return null;
  return <KeyNotice key="key" k={k} st={st} />;
}

function KeyNotice({ k, st }: { k: BackupKey; st: BackupKeyStatus }) {
  const btn = useRef<HTMLButtonElement>(null);
  return (
    <Notice
      icon={KeyIcon}
      tone="warn"
      action={
        <Button ref={btn} variant="outline" size="sm" onClick={() => void k.show(btn.current)}>
          <KeyIcon aria-hidden="true" />
          {t('settings.showTheKey')}
        </Button>
      }
    >
      <span className="grid gap-1">
        <span className="font-medium">{st.key ? t('settings.takeACopyOfThe') : t('settings.backupsAreEncryptedWithA')}</span>
        <span>
          {st.key ? t('settings.everyBackupIsEncryptedWith', { fingerprint: st.key.fingerprint }) : t('settings.theFirstBackupMakesIt')}
        </span>
      </span>
    </Notice>
  );
}

/** Encryption: the switch, the key's facts, why a copy matters, and the key's actions. */
export function EncryptionSection({ k, onKeysChanged }: { k: BackupKey; onKeysChanged: () => void }) {
  const st = k.r.value;
  const { ask, Asking } = useAsk();
  const switchId = useId();
  // the switch as asked while its write is on its way (Core's answer replaces it)
  const [want, setWant] = useState<boolean | null>(null);
  const [rotating, setRotating] = useState(false);
  const [adding, setAdding] = useState(false);
  const newBtn = useRef<HTMLButtonElement>(null);
  const addBtn = useRef<HTMLButtonElement>(null);
  const showBtn = useRef<HTMLButtonElement>(null);
  const toggleEl = useRef<HTMLElement>(null);
  if (!st)
    return (
      <Section title={t('settings.encryption')}>
        {k.r.fault ? (
          <FaultNotice of={k.r} />
        ) : (
          <p role="status" className="text-ui text-muted-foreground">
            {t('settings.reading')}
          </p>
        )}
      </Section>
    );
  const on = want ?? st.encrypt;
  /** the notice over the page says it, and holds Show the key */
  const noticed = st.encrypt && !st.key?.saved;
  const toggle = async (v: boolean) => {
    if (want !== null) return;
    // turning encryption off takes the same proof as seeing the key (turning it on needs none)
    if (!v && !(await unlockSecrets(() => toggleEl.current ?? undefined))) return;
    setWant(v);
    try {
      await write('UpdateBackupEncryption', { encrypt: v });
      k.r.mutate((s) => (s ? { ...s, encrypt: v } : s));
      if (v) toast.success(t('settings.newBackupsAreEncrypted'), { timeout: 2400 });
      else toast.warning(t('settings.newBackupsAreNotEncrypted'), { timeout: 2400 });
    } catch (e) {
      if (!(e instanceof ApprovalWaits)) toast.error(t('settings.thatDidNotGoThrough'), { description: errorText(e) });
    } finally {
      setWant(null);
      k.r.refetch();
    }
  };
  const rotate = async () => {
    if (!(await unlockSecrets(() => newBtn.current ?? undefined))) return;
    const ok = await ask({
      title: t('settings.makeANewBackupKey'),
      body: t('settings.newBackupsAreEncryptedWith', {
        v: st.key ? t('settings.theKeyFingerprintStaysOn', { fingerprint: st.key.fingerprint }) : '',
      }).trim(),
      confirm: t('settings.makeANewKey'),
      cancel: t('settings.keepTheCurrentKey'),
    });
    if (!ok) return;
    setRotating(true);
    try {
      k.setShown(await write('RotateBackupKey', {}));
    } catch (e) {
      if (!(e instanceof ApprovalWaits)) toast.error(t('settings.noNewKeyWasMade'), { description: errorText(e) });
    } finally {
      setRotating(false);
      k.r.refetch();
    }
  };
  const key = st.key;
  const copy: ReactNode = key?.saved
    ? t('settings.takenAgoV', {
        ago: key.saved_at ? ago(key.saved_at) : '',
        v: key.saved_by ? ' ' + t('settings.bySavedBy', { saved_by: key.saved_by }) : '',
      })
    : t('settings.notTakenYet');
  return (
    <Section
      title={t('settings.encryption')}
      description={st.encrypt ? t('settings.newBackupsAreEncrypted') : t('settings.newBackupsAreNotEncrypted')}
    >
      <div className="grid gap-4">
        <div className="flex items-start justify-between gap-4">
          <span className="grid min-w-0 gap-0.5">
            <Label htmlFor={switchId} id={`${switchId}-label`} className="text-ui font-medium text-foreground">
              {t('settings.encryptNewBackups')}
            </Label>
            <span className="text-meta text-muted-foreground">{t('settings.coreSDatabaseAndEvery')}</span>
          </span>
          <Switch
            id={switchId}
            ref={toggleEl}
            aria-labelledby={`${switchId}-label`}
            checked={on}
            onCheckedChange={(v) => void toggle(v)}
            className="mt-0.5 shrink-0"
          />
        </div>
        <SideFacts
          rows={[
            [
              t('settings.backupKey'),
              key ? (
                <Mono copy={key.fingerprint} className="text-left break-normal">
                  {key.fingerprint}
                </Mono>
              ) : (
                t('settings.madeWithTheFirstBackup')
              ),
            ],
            ...(key
              ? ([
                  [
                    t('settings.made'),
                    key.created_at ? `${dateTime(key.created_at)}, ${ago(key.created_at)}` : t('settings.putInPlaceByHand'),
                  ],
                  [t('settings.aCopy'), <span className={key.saved ? undefined : 'text-warning-text'}>{copy}</span>],
                  [t('settings.onCoreSHost'), <Mono>{key.file}</Mono>],
                ] as [ReactNode, ReactNode][])
              : []),
            ...(st.old.length
              ? ([
                  [
                    t('settings.keptForOlderBackups'),
                    <span className="font-mono text-[0.95em]">{list(st.old.map((o) => o.fingerprint))}</span>,
                  ],
                ] as [ReactNode, ReactNode][])
              : []),
          ]}
        />
        {noticed ? null : <p className="text-meta text-muted-foreground">{t('settings.theKeyOpensEveryEncrypted')}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {key && !key.saved && !noticed ? (
            <Button ref={showBtn} variant="outline" size="sm" onClick={() => void k.show(showBtn.current)}>
              <KeyIcon aria-hidden="true" />
              {t('settings.showTheKey')}
            </Button>
          ) : null}
          <Button ref={newBtn} variant="ghost" size="sm" working={rotating} onClick={() => void (rotating ? undefined : rotate())}>
            <RefreshIcon aria-hidden="true" />
            {t('settings.makeANewKey')}
          </Button>
          <Button
            ref={addBtn}
            variant="ghost"
            size="sm"
            onClick={async () => {
              if (await unlockSecrets(() => addBtn.current ?? undefined)) setAdding(true);
            }}
          >
            <PlusIcon aria-hidden="true" />
            {t('settings.addAKey')}
          </Button>
        </div>
      </div>
      <AddKey
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={() => {
          setAdding(false);
          k.r.refetch();
          onKeysChanged();
        }}
      />
      <Asking />
    </Section>
  );
}

/**
 * Facts in a card of the side column: each label over its value where the card is narrow (a phone, or a long German
 * label beside a value that would be squeezed), beside it otherwise.
 */
export function SideFacts({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <div className="@container">
      <Facts rows={rows} className="@max-[20rem]:grid-cols-1 @max-[20rem]:gap-y-0.5 @max-[20rem]:[&>div>dd]:pb-2" />
    </div>
  );
}

/** The key shown once: copy it or download its file, then "I saved it" lets Done close it. */
export function ShownKey({ k }: { k: BackupKey }) {
  const [saved, setSaved] = useState(false);
  const shown = k.shown;
  const done = () => {
    k.setShown(null);
    setSaved(false);
  };
  const copy = () =>
    void navigator.clipboard
      ?.writeText(shown?.text ?? '')
      .then(() => toast.success(t('settings.backupKeyCopied'), { timeout: 1400 }))
      .catch(() => toast.error(t('login.copyFailed')));
  const download = () => {
    if (!shown) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([shown.text], { type: 'text/plain' }));
    a.download = shown.file_name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <Dialog open={!!shown} onOpenChange={(o) => !o && saved && done()}>
      <DialogContent showCloseButton={false} className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('settings.yourBackupKey')}</DialogTitle>
          <DialogDescription>{t('settings.theKeyFingerprintOpensEvery', { fingerprint: shown?.fingerprint ?? '' })}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 rounded-md border border-border bg-muted p-3">
          <code data-key-text="" className="font-mono text-ui break-all select-all">
            {shown?.text.split('\n').find((l) => l.startsWith(KEY_LINE))}
          </code>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={download}>
              <DownloadIcon aria-hidden="true" />
              {t('settings.downloadKeyFile')}
            </Button>
            <Button variant="outline" size="sm" onClick={copy}>
              <CopyIcon aria-hidden="true" />
              {t('settings.copy')}
            </Button>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Checkbox id="backup-key-saved" checked={saved} onCheckedChange={(v) => setSaved(!!v)} />
          <Label htmlFor="backup-key-saved" className="cursor-pointer">
            {t('settings.iSavedItSomewhereApart')}
          </Label>
        </div>
        <DialogFooter>
          <Why why={saved ? undefined : t('settings.sayYouSavedTheKey')}>
            <Button onClick={() => saved && done()}>{t('settings.done')}</Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A key from another Core (or one rotated away and lost here): pasted, or read from its file. */
function AddKey({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: () => void }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const why = text.includes(KEY_LINE) ? undefined : t('settings.addKeyNeedsItsText');
  const close = () => {
    setText('');
    setErr('');
    onClose();
  };
  const add = async () => {
    if (why || busy) return;
    setBusy(true);
    setErr('');
    try {
      const r = await write('AddBackupKey', { key: text });
      if (r.already) toast.success(t('settings.coreAlreadyHasTheKey', { fingerprint: r.fingerprint }), { timeout: 2600 });
      else
        toast.success(t('settings.addedTheKeyFingerprint', { fingerprint: r.fingerprint }), {
          description: t('settings.theBackupsItEncryptedOpen'),
          timeout: 2600,
        });
      setText('');
      onAdded();
    } catch (e) {
      if (!(e instanceof ApprovalWaits)) setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('settings.addABackupKey')}</DialogTitle>
          <DialogDescription>{t('settings.aKeyFromAnotherCore')}</DialogDescription>
        </DialogHeader>
        <Field invalid={!!err}>
          <FieldLabel>{t('settings.theKeyFileSText')}</FieldLabel>
          <Textarea
            value={text}
            onValueChange={(v) => {
              setText(String(v));
              setErr('');
            }}
            placeholder={t('settings.vigilBackupKey1')}
            minRows={2}
            maxRows={4}
            className="font-mono"
            spellCheck={false}
          />
          <FieldError match={!!err}>{err}</FieldError>
        </Field>
        <div>
          <input
            ref={file}
            type="file"
            accept=".txt,.key,text/plain"
            hidden
            onChange={async (e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (f) setText(await f.text());
              setErr('');
            }}
          />
          <Button variant="outline" size="sm" onClick={() => file.current?.click()}>
            <FileUpIcon aria-hidden="true" />
            {t('settings.readItFromItsFile')}
          </Button>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {t('settings.cancel')}
          </Button>
          <Why why={busy ? undefined : why}>
            <Button working={busy} onClick={() => void add()}>
              {t('settings.addKey')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** a backup's words in its row: encrypted with which key, or not; `cell` for its own cell, else inside a line */
export function encryptionWords(b: { encrypted?: boolean; key_id?: string; key_here?: boolean }, cell?: boolean): string {
  const fp = keyIdWords(b.key_id);
  if (cell)
    return !b.encrypted
      ? t('settings.notEncryptedCell')
      : b.key_here === false
        ? t('settings.encryptedWithAnotherKey', { fp })
        : t('settings.encrypted');
  if (!b.encrypted) return t('settings.notEncrypted');
  return b.key_here === false ? t('settings.encryptedWithFpAKey', { fp }) : t('settings.encryptedWord');
}
/** a key id in fours, as its fingerprint is written */
export const keyIdWords = (id: string | undefined) => (id ? (id.match(/.{1,4}/g) ?? []).join(' ') : '');
