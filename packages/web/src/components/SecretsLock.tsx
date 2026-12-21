/**
 * The secrets password's pieces (lib/secrets.ts holds its state):
 *
 *   <SecretsUnlock/>     the dialog unlockSecrets() opens: the password, once per grant
 *   <SecretsPassword/>   its section on Variables and secrets: whether one is set, this session's grant (how long it
 *                        has left, Lock now), and set, change, reset with the recovery key, a new recovery key, and the
 *                        vault key (its id, New vault key, asked first)
 *   <SecretTextRow/>     a config's secret field (a webhook secret): the eye in the field, through the same grant
 *   useSecretReveal()    the same eye for a field of one's own (an alerter's endpoint: RevealTextField with it)
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { Checkbox } from '@/etro/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { Label } from '@/etro/ui/label';
import { PasswordInput } from '@/etro/ui/password-input';
import { toast } from '@/etro/ui/toast';
import { CopyIcon, DownloadIcon, KeyIcon, LockIcon, RefreshIcon } from '@/etro/ui/icons';
import { type ReadResult, read, write } from '../lib/api';
import { signal, useValue } from '../lib/signal';
import { useUser } from '../lib/store';
import { ago } from '../lib/format';
import {
  cancelUnlock,
  lockSecrets,
  refreshSecretsStatus,
  secretsChanged,
  secretsEpoch,
  secretsStatus,
  tryUnlock,
  unlockAsked,
  unlockSecrets,
} from '../lib/secrets';
import { TextRow, type FieldReveal } from './ConfigForm';
import { useAsk } from './AskFirst';
import { Facts, Section } from './page';
import { t } from '../i18n';
import { PASSWORD_WORDS } from '../lib/sign-in-info';

// ------------------------------------------------------------------ unlock
/** Every mounted SecretsUnlock, in order: only the first draws the dialog (a page and its secret fields may each mount one). */
const unlockOwners = signal<symbol[]>([]);

export function SecretsUnlock() {
  const [me] = useState(() => Symbol('unlock'));
  useEffect(() => {
    unlockOwners.set((xs) => [...xs, me]);
    return () => unlockOwners.set((xs) => xs.filter((x) => x !== me));
  }, [me]);
  return useValue(unlockOwners)[0] === me ? <UnlockDialog /> : null;
}

function UnlockDialog() {
  const asked = useValue(unlockAsked);
  const st = useValue(secretsStatus);
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const minutes = Math.round((st?.grant_seconds ?? 300) / 60);
  const go = async () => {
    if (!pw || busy) return;
    setBusy(true);
    const e = await tryUnlock(pw);
    setBusy(false);
    if (e) return setErr(e);
    // Core's Update for the unlock says it went through (its toast); the dialog says how long it lasts
    setPw('');
    setErr('');
  };
  const close = () => {
    setPw('');
    setErr('');
    cancelUnlock();
  };
  return (
    <Dialog open={!!asked} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('parts.showSecrets')}</DialogTitle>
          <DialogDescription>{t('parts.enterTheSecretsPasswordSecrets', { minutes })}</DialogDescription>
        </DialogHeader>
        <Field invalid={!!err}>
          <FieldLabel>{t('parts.secretsPassword')}</FieldLabel>
          <PasswordInput
            value={pw}
            onChange={(e) => {
              setPw(e.currentTarget.value);
              setErr('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void go();
            }}
            autoComplete="off"
            autoFocus
            messages={PASSWORD_WORDS()}
          />
          <FieldError match={!!err}>{err}</FieldError>
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {t('parts.cancel')}
          </Button>
          <Button disabled={!pw || busy} loading={busy} onClick={() => void go()}>
            {t('parts.showSecrets')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ the recovery key, shown once
function RecoveryKey({ value, onDone }: { value: string | null; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (value) setSaved(false);
  }, [value]);
  const copy = () =>
    void navigator.clipboard
      ?.writeText(value ?? '')
      .then(() => toast.success(t('parts.recoveryKeyCopied'), { timeout: 1400 }))
      .catch(() => toast.error(t('login.copyFailed')));
  const download = () => {
    const blob = new Blob([t('parts.vigilSecretsRecoveryKeyValue', { value })], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'vigil-recovery-key.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <Dialog open={!!value} onOpenChange={(o) => !o && saved && onDone()}>
      <DialogContent showCloseButton={false} className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('parts.yourRecoveryKey')}</DialogTitle>
          <DialogDescription>{t('parts.itResetsTheSecretsPassword')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 rounded-md border border-border bg-muted p-3">
          <code className="font-mono text-ui break-all select-all">{value}</code>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={copy}>
              <CopyIcon aria-hidden="true" />
              {t('parts.copy')}
            </Button>
            <Button variant="outline" size="sm" onClick={download}>
              <DownloadIcon aria-hidden="true" />
              {t('parts.download')}
            </Button>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Checkbox id="secrets-recovery-saved" checked={saved} onCheckedChange={(v) => setSaved(!!v)} />
          <Label htmlFor="secrets-recovery-saved" className="cursor-pointer">
            {t('parts.iSavedItSomewhereSafe')}
          </Label>
        </div>
        <DialogFooter>
          <Button disabled={!saved} onClick={onDone}>
            {t('parts.done2')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ set, change, reset, a new key
type Flow = 'set' | 'change' | 'reset' | 'rotate';
const FLOW: Record<Flow, () => { title: string; description: string; go: string; old?: string }> = {
  set: () => ({ title: t('parts.setASecretsPassword'), description: t('parts.onceItIsSetShowing'), go: t('parts.setThePassword') }),
  change: () => ({
    title: t('parts.changeTheSecretsPassword'),
    description: t('parts.everySessionThatShowsSecrets'),
    go: t('parts.changeIt'),
    old: t('parts.currentSecretsPassword'),
  }),
  reset: () => ({
    title: t('parts.resetWithTheRecoveryKey'),
    description: t('parts.theRecoveryKeyWorksOnce'),
    go: t('parts.resetThePassword'),
    old: t('parts.recoveryKey'),
  }),
  rotate: () => ({
    title: t('parts.makeANewRecoveryKey'),
    description: t('parts.theKeyYouHaveNow'),
    go: t('parts.makeANewKey'),
    old: t('parts.secretsPassword'),
  }),
};

function FlowDialog({ flow, onClose, onKey }: { flow: Flow | null; onClose: () => void; onKey: (key: string) => void }) {
  const st = useValue(secretsStatus);
  const [old, setOld] = useState('');
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // what it says stays while the dialog leaves
  const [shown, setShown] = useState<Flow>('set');
  useEffect(() => {
    if (flow) setShown(flow);
  }, [flow]);
  const f = FLOW[flow ?? shown]();
  const min = st?.min_length ?? 8;
  const needsNew = (flow ?? shown) !== 'rotate';
  const short = needsNew && pw.length > 0 && [...pw].length < min;
  const differ = needsNew && again.length > 0 && again !== pw;
  const ready = (!f.old || !!old) && (!needsNew || ([...pw].length >= min && pw === again));
  const clear = () => {
    setOld('');
    setPw('');
    setAgain('');
    setErr('');
  };
  const close = () => {
    clear();
    onClose();
  };
  const go = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      const r =
        flow === 'set'
          ? await write('SetSecretsPassword', { password: pw })
          : flow === 'change'
            ? await write('ChangeSecretsPassword', { old_password: old, password: pw })
            : flow === 'reset'
              ? await write('ResetSecretsPasswordWithRecoveryKey', { recovery_key: old, password: pw })
              : await write('RotateSecretsRecoveryKey', { password: old });
      await secretsChanged();
      clear();
      onClose();
      if ('recovery_key' in r && typeof r.recovery_key === 'string' && r.recovery_key) onKey(r.recovery_key);
      else toast.success(t('parts.secretsPasswordChanged'), { timeout: 1600 });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const reset = (flow ?? shown) === 'reset';
  return (
    <Dialog open={!!flow} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{f.title}</DialogTitle>
          <DialogDescription>{f.description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          {f.old ? (
            <Field>
              <FieldLabel>{f.old}</FieldLabel>
              {reset ? (
                <Input
                  value={old}
                  onChange={(e) => {
                    setOld(e.currentTarget.value);
                    setErr('');
                  }}
                  className="font-mono"
                  autoComplete="off"
                  placeholder={t('parts.vsrk')}
                />
              ) : (
                <PasswordInput
                  value={old}
                  onChange={(e) => {
                    setOld(e.currentTarget.value);
                    setErr('');
                  }}
                  autoComplete="off"
                  messages={PASSWORD_WORDS()}
                />
              )}
            </Field>
          ) : null}
          {needsNew ? (
            <>
              <Field invalid={short}>
                <FieldLabel>{(flow ?? shown) === 'set' ? t('parts.secretsPassword') : t('parts.newSecretsPassword')}</FieldLabel>
                <PasswordInput
                  value={pw}
                  onChange={(e) => {
                    setPw(e.currentTarget.value);
                    setErr('');
                  }}
                  autoComplete="new-password"
                  messages={PASSWORD_WORDS()}
                />
                {short ? (
                  <FieldError match>{t('parts.atLeastMinCharacters', { min })}</FieldError>
                ) : (
                  <FieldDescription>{t('parts.atLeastMinCharactersNot', { min })}</FieldDescription>
                )}
              </Field>
              <Field invalid={differ}>
                <FieldLabel>{t('parts.theSameAgain')}</FieldLabel>
                <PasswordInput
                  value={again}
                  onChange={(e) => {
                    setAgain(e.currentTarget.value);
                    setErr('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void go();
                  }}
                  autoComplete="new-password"
                  messages={PASSWORD_WORDS()}
                />
                <FieldError match={differ}>{t('parts.theTwoAreNotThe')}</FieldError>
              </Field>
            </>
          ) : null}
          {err ? (
            <p role="alert" className="text-ui text-destructive-text">
              {err}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {t('parts.cancel')}
          </Button>
          <Button disabled={!ready || busy} loading={busy} onClick={() => void go()}>
            {f.go}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ the section
/** Minutes and seconds left on a grant, ticking. */
function useLeft(expires: number | undefined) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!expires) return;
    const it = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(it);
  }, [expires]);
  if (!expires) return '';
  const s = Math.max(0, Math.round((expires - now) / 1000));
  // i18n-ignore: a clock's digits
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function SecretsPassword() {
  const admin = !!useUser()?.admin;
  const st = useValue(secretsStatus);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    void refreshSecretsStatus();
  }, []);
  const left = useLeft(st?.expires_at);
  if (!admin || !st) return null;
  return (
    <>
      <Section
        title={t('parts.secretsPassword')}
        description={st.password_set ? (st.unlocked ? t('parts.secretsShownInThisBrowser') : t('parts.set')) : t('parts.notSet')}
      >
        {st.password_set ? (
          <div className="grid gap-4">
            <Facts
              rows={[
                [t('parts.set'), st.set_at ? ago(st.set_at) : '—'],
                ...(st.changed_at && st.changed_at !== st.set_at ? ([[t('fleet.changed'), ago(st.changed_at)]] as [string, string][]) : []),
                [t('parts.recoveryKeyMade'), st.recovery_key_made_at ? ago(st.recovery_key_made_at) : '—'],
                [t('parts.thisBrowser'), st.unlocked ? t('parts.showsSecretsForLeftMore', { left }) : t('parts.showsSecretsMasked')],
              ]}
            />
            {/* a long label (German's "Mit dem Wiederherstellungsschlüssel zurücksetzen") wraps inside its button on a
                phone, never pushing the page sideways */}
            <div className="flex flex-wrap gap-2 [&>[data-slot=button]]:h-auto [&>[data-slot=button]]:min-h-7 [&>[data-slot=button]]:max-w-full [&>[data-slot=button]]:whitespace-normal [&>[data-slot=button]]:text-left">
              {st.unlocked ? (
                <Button variant="secondary" size="sm" onClick={() => void lockSecrets()}>
                  <LockIcon aria-hidden="true" />
                  {t('parts.lockNow')}
                </Button>
              ) : null}
              <Button variant="ghost" size="sm" onClick={() => setFlow('change')}>
                <KeyIcon aria-hidden="true" />
                {t('parts.changeIt')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setFlow('reset')}>
                <KeyIcon aria-hidden="true" />
                {t('parts.resetWithTheRecoveryKey')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setFlow('rotate')}>
                <RefreshIcon aria-hidden="true" />
                {t('parts.newRecoveryKey')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid gap-3">
            <p className="text-ui text-muted-foreground">{t('parts.noneIsSetEveryAdmin')}</p>
            <div>
              <Button variant="secondary" onClick={() => setFlow('set')}>
                <KeyIcon aria-hidden="true" />
                {t('parts.setASecretsPassword')}
              </Button>
            </div>
          </div>
        )}
        <VaultKey />
      </Section>
      <FlowDialog flow={flow} onClose={() => setFlow(null)} onKey={setKey} />
      <RecoveryKey value={key} onDone={() => setKey(null)} />
      <SecretsUnlock />
    </>
  );
}

// ------------------------------------------------------------------ the vault key
type VaultStatus = ReadResult<'GetVaultKeyStatus'>;

/** The key every secret is sealed with: its id, and a new one (every secret sealed again), asked first. */
function VaultKey() {
  const [st, setSt] = useState<VaultStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const { ask, Asking } = useAsk();
  const btn = useRef<HTMLButtonElement>(null);
  const load = () => void read('GetVaultKeyStatus').then(setSt, () => setSt(null));
  useEffect(() => {
    load();
  }, []);
  const rotate = async () => {
    const secrets = secretsStatus();
    // once a secrets password is set, a new key needs the same proof as showing a secret
    if (secrets?.password_set && !secrets.sees_secrets && !(await unlockSecrets(() => btn.current ?? undefined))) return;
    if (
      !(await ask({
        title: t('parts.makeANewVaultKey'),
        body: t('parts.everySecretVigilKeepsIs', { key_id: st?.key_id ?? '' }),
        confirm: t('parts.makeANewKey'),
      }))
    )
      return;
    setBusy(true);
    try {
      const r = await write('RotateVaultKey', {});
      const words = t('parts.newVaultKeyResealedV', {
        resealed: r.resealed,
        v2: r.unopened ? t('parts.unopenedCouldNotBeOpened', { unopened: r.unopened }) : '',
      });
      if (r.unopened) toast.warning(words, { timeout: 3200 });
      else toast.success(words, { timeout: 3200 });
      load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!st) return null;
  return (
    <div className="mt-4 grid gap-3 border-t border-border pt-4">
      <Facts
        rows={[
          [t('parts.vaultKey'), <span className="font-mono">{st.key_id}</span>],
          ...(st.rotated_at ? ([[t('parts.newKeyMade'), ago(st.rotated_at)]] as [string, string][]) : []),
          ...(st.old_key_ids.length
            ? ([[t('parts.keptForOlderBackups'), t('count.key', { n: st.old_key_ids.length })]] as [string, string][])
            : []),
        ]}
      />
      <div>
        {st.from_env ? (
          <p className="text-ui text-muted-foreground">{t('parts.theVaultKeyComesFrom')}</p>
        ) : (
          <Button ref={btn} variant="ghost" size="sm" disabled={busy} loading={busy} onClick={() => void rotate()}>
            <RefreshIcon aria-hidden="true" />
            {t('parts.newVaultKey')}
          </Button>
        )}
      </div>
      <Asking />
    </div>
  );
}

// ------------------------------------------------------------------ the eye on a field
/**
 * The eye in one secret field of a config (ConfigForm's FieldReveal). A stored value comes masked (******** from Core:
 * a secrets password is set and this browser holds no grant): the eye asks for the password first; Core then sends the
 * values as they are (useResource reads the resource again) and the field shows its text. A second press, or a grant
 * that runs out, masks it again. Admins only for a stored secret: nobody else is ever shown one (Core sends them
 * ******** whatever happens). What anyone types in place of it is theirs to see: the eye then only switches the field
 * between dots and text, asking nothing.
 */
export function useSecretReveal(value: unknown): FieldReveal & { masked: boolean } {
  const [on, setOn] = useState(false);
  const epoch = useValue(secretsEpoch);
  const admin = !!useUser()?.admin;
  // locked again, or the grant ran out: the field goes back to dots
  const seen = useRef(epoch);
  useEffect(() => {
    if (seen.current === epoch) return;
    seen.current = epoch;
    setOn(false);
  }, [epoch]);
  const masked = value === '********';
  const can = !!value && (admin || !masked);
  // text only while asked for and no longer masked (the real value arrives a moment after the password)
  const shown = on && can && !masked;
  return {
    shown,
    can,
    masked,
    toggle: (eye: HTMLElement) => {
      if (shown) return setOn(false);
      void (async () => {
        if (masked && !(await unlockSecrets(() => eye))) return;
        setOn(true);
      })();
    },
  };
}

/** TextRow for a secret (a resource's own webhook secret): dots, and the eye in the field. */
export function SecretTextRow({
  d,
  k,
  label,
  line,
  dependent,
}: {
  d: { draft: Record<string, any>; set: (k: any, v: any) => void };
  k: string;
  label: string;
  line?: ReactNode;
  dependent?: boolean;
}) {
  const r = useSecretReveal(d.draft[k]);
  return (
    <>
      <TextRow d={d} k={k} label={label} reveal={r} dependent={dependent} line={line} />
      <SecretsUnlock />
    </>
  );
}
