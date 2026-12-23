/**
 * Setting up two-step sign-in, as a session that may only do that can (EnrolGate): an authenticator app (its key, the
 * six digits it shows, then the recovery codes, kept before anything else opens) and a passkey (named after its
 * device, made by the browser). Both ask for the password first where the account has one (Core's reauth). What the
 * full account page adds (turning the authenticator off, new recovery codes, renaming or removing a passkey) Core
 * refuses to an enrol-only session, so it is not offered here.
 */
import { useRef, useState } from 'react';
import { browserSupportsWebAuthn, startRegistration, type PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser';
import { Button } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldLabel } from '@/etro/ui/field';
import { DownloadIcon, FingerprintIcon, KeyIcon, PlusIcon, ShieldCheckIcon } from '@/etro/ui/icons';
import { Input } from '@/etro/ui/input';
import { InputOTP } from '@/etro/ui/input-otp';
import { Label } from '@/etro/ui/label';
import { PasswordInput } from '@/etro/ui/password-input';
import { QrCode } from '@/etro/ui/qr-code';
import { useSleight } from '@/etro/hooks/use-sleight';
import { toast } from '@/etro/ui/toast';
import { auth, ApiError } from '../lib/api';
import { useTrackDraft } from '../lib/drafts';
import { asksToSignInAgain } from '../lib/sign-in-again';
import { useRead } from '../lib/reads';
import { ago } from '../lib/format';
import { Section } from '../components/page';
import { Why } from '../components/why';
import { t } from '../i18n';
import { PASSWORD_WORDS } from '../lib/sign-in-info';

/** what /auth/me says of a person who may only set up two-step sign-in */
export interface EnrollingUser {
  username: string;
  has_password?: boolean;
  totp_enabled?: boolean;
  linked_logins?: Record<string, unknown>;
}
interface PasskeyRow {
  /** how it was added, and whether it stays on one device (as its authenticator said) */
  kind?: 'passkey' | 'security_key';
  device_type?: 'singleDevice' | 'multiDevice';
  id: string;
  name: string;
  created_at: number;
  last_used_at?: number;
}

/** Whether changing how the account signs in asks for a password: a local one, or a directory user's directory password. */
const asksPassword = (u: EnrollingUser) => !!u.has_password || !!u.linked_logins?.Ldap;
const passwordWord = (u: EnrollingUser) => (u.linked_logins?.Ldap ? t('profile.yourDirectoryPassword') : t('profile.yourPassword'));
const words = (e: unknown) => (e instanceof ApiError ? e.message : String((e as Error)?.message ?? e));

/** On or off, as a word on a quiet chip. */
function OnOff({ on }: { on: boolean }) {
  return (
    <span className="inline-flex h-6 items-center rounded-full border border-border px-2 text-meta text-muted-foreground">
      {on ? t('profile.on') : t('profile.off')}
    </span>
  );
}

/** Asks for the password before changing how the account signs in. */
function ConfirmItIsYou({
  open,
  user,
  onClose,
  onConfirm,
}: {
  open: boolean;
  user: EnrollingUser;
  onClose: () => void;
  onConfirm: (proof: { password?: string }) => Promise<boolean>;
}) {
  const [password, setPassword] = useState('');
  const [working, setWorking] = useState(false);
  const close = () => {
    setPassword('');
    onClose();
  };
  const go = async () => {
    if (!password || working) return;
    setWorking(true);
    const ok = await onConfirm({ password });
    setWorking(false);
    if (ok) close();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t('profile.setUpTwoStepSign')}</DialogTitle>
          <DialogDescription>{t('profile.confirmItIsYouFirst')}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            void go();
          }}
        >
          <Field name="password">
            <FieldLabel>{passwordWord(user)}</FieldLabel>
            <PasswordInput
              value={password}
              onChange={(e) => setPassword(e.currentTarget.value)}
              autoComplete="current-password"
              autoFocus
              messages={PASSWORD_WORDS()}
            />
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>
              {t('profile.cancel')}
            </Button>
            <Button type="submit" disabled={!password} working={working}>
              {t('profile.continue')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * An authenticator app: Set up (the password first), then its key and the six digits it shows, checked as the sixth
 * lands; once on, the recovery codes, which stay until the person says they kept them (`onKept`): they are not shown
 * again, so the window does not open over them.
 */
export function AuthenticatorCard({ user, onKept }: { user: EnrollingUser; onKept: () => void }) {
  const [asking, setAsking] = useState(false);
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  // they are not shown again: closing the window asks first
  useTrackDraft(!!codes, undefined, true);
  const cells = useRef<HTMLDivElement>(null);
  const check = useSleight({ pace: 650, ceiling: 0.88, failure: 'unwind', finish: 260 }, { name: 'totp-confirm' });

  const begin = async (proof: { password?: string } = {}) => {
    try {
      setSetup(await auth.post<{ secret: string; uri: string }>('totp/enroll', proof));
      return true;
    } catch (e) {
      if (!asksToSignInAgain(e)) toast.error(t('settings.thatDidNotGoThrough'), { description: words(e) });
      return false;
    }
  };
  const confirm = async (c: string) => {
    const r = await check.run(() => auth.post<{ recovery_codes: string[] }>('totp/confirm', { code: c }));
    if (r.ok) {
      setSetup(null);
      setCode('');
      setCodes(r.value.recovery_codes);
    } else if (!r.superseded) {
      toast.error(t('profile.thatCodeDidNotMatch'), { description: words(r.error) });
      // a refused code goes, so the next one is typed at once
      setCode('');
      cells.current?.querySelector<HTMLInputElement>('[data-slot=input-otp-slot]')?.focus();
    }
  };
  const save = () => {
    const blob = new Blob([t('profile.vigilRecoveryCodesForUsername', { username: user.username, join: codes!.join('\n') })], {
      type: 'text/plain',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'vigil-recovery-codes.txt'; // i18n-ignore: a file's name
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const on = !!codes || !!user.totp_enabled;
  return (
    <Section
      title={t('profile.authenticatorApp')}
      actions={
        <>
          <OnOff on={on} />
          {!on && !setup ? (
            <Button size="sm" variant="outline" onClick={() => (asksPassword(user) ? setAsking(true) : void begin())} data-enrol="totp">
              {t('profile.setUp')}
            </Button>
          ) : null}
        </>
      }
    >
      {codes ? (
        <div className="grid gap-4" data-recovery-codes="">
          <p className="text-ui text-muted-foreground">{t('profile.keepTheseSomewhereSafeEach')}</p>
          <ol className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-lg border border-border bg-background px-4 py-3 font-mono text-ui tabular-nums sm:grid-cols-3">
            {codes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ol>
          <div className="flex flex-wrap items-center gap-2">
            <CopyButton value={codes.join('\n')} variant="outline" copiedLabel={t('profile.copied')} failedLabel={t('login.copyFailed')}>
              {t('profile.copy')}
            </CopyButton>
            <Button size="sm" variant="outline" onClick={save}>
              <DownloadIcon aria-hidden="true" />
              {t('profile.saveAsAFile')}
            </Button>
            <Button size="sm" className="ms-auto" onClick={onKept}>
              {t('profile.iHaveKeptThem')}
            </Button>
          </div>
        </div>
      ) : setup ? (
        <div className="grid gap-5 sm:grid-cols-[auto_minmax(0,1fr)]" data-totp-setup="">
          <QrCode
            value={setup.uri}
            level="L"
            size={164}
            label={t('profile.scanWithYourAuthenticatorApp')}
            className="justify-self-center sm:justify-self-start"
          />
          <div className="grid min-w-0 content-start gap-4">
            <p className="text-ui text-muted-foreground">{t('profile.scanTheCodeWithYour')}</p>
            <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-background py-1 ps-3 pe-1">
              <code className="flex min-w-0 flex-1 flex-wrap gap-x-2 font-mono text-ui">
                {(setup.secret.match(/.{1,4}/g) ?? []).map((g, i) => (
                  <span key={i}>{g}</span>
                ))}
              </code>
              <CopyButton
                value={setup.secret}
                aria-label={t('profile.copy')}
                copiedLabel={t('profile.copied')}
                failedLabel={t('login.copyFailed')}
              />
            </div>
            <div className="grid gap-1.5" ref={cells}>
              <Label htmlFor="enrol-totp-code">{t('profile.theSixDigitsItShows')}</Label>
              <InputOTP
                id="enrol-totp-code"
                length={6}
                value={code}
                onValueChange={(v) => {
                  setCode(v);
                  if (check.status === 'failed') check.reset();
                }}
                onValueComplete={(v) => void confirm(v)}
                sleight={{ value: check.value, status: check.status }}
                messages={{ checking: t('login.checkingTheCode'), accepted: t('login.codeAccepted'), refused: t('login.codeRefused') }}
              />
              {check.status === 'failed' ? <p className="text-meta text-destructive-text">{t('profile.tryTheNextCode')}</p> : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button disabled={code.length !== 6 || check.status === 'working'} onClick={() => void confirm(code)}>
                {t('profile.turnOn')}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setSetup(null);
                  setCode('');
                  check.reset();
                }}
              >
                {t('profile.cancel')}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="grid size-9 shrink-0 place-items-center rounded-lg border border-border text-muted-foreground [&_svg]:size-4"
          >
            <ShieldCheckIcon />
          </span>
          <div className="grid gap-0.5">
            <span className="text-ui font-medium">
              {on ? t('profile.yourAuthenticatorAsksToo') : t('profile.yourPasswordAloneSignsYou')}
            </span>
            <span className="text-ui text-muted-foreground">
              {on ? t('profile.signingInWithYourPassword') : t('profile.withItOnSigningIn')}
            </span>
          </div>
        </div>
      )}
      <ConfirmItIsYou open={asking} user={user} onClose={() => setAsking(false)} onConfirm={begin} />
    </Section>
  );
}

/** Passkeys: the ones the account has, and Add a passkey (named after its device, the password first, then the browser). */
export function PasskeysCard({ user, onAdded }: { user: EnrollingUser; onAdded: () => void }) {
  const keys = useRead(() => auth.get<PasskeyRow[]>('passkeys'), [], { fallback: [] });
  // what is being added: a passkey (signs in on its own) or a security key (a second step), or nothing
  const [adding, setAdding] = useState<'passkey' | 'security_key' | null>(null);
  const naming = !!adding;
  const security = adding === 'security_key';
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [working, setWorking] = useState(false);
  const needsProof = asksPassword(user) || !!user.totp_enabled;
  const [supported] = useState(() => browserSupportsWebAuthn());
  const close = () => {
    setAdding(null);
    setPassword('');
    setCode('');
  };
  const add = async () => {
    if (working || (needsProof && !password && !code)) return;
    setWorking(true);
    try {
      const options = await auth.post<PublicKeyCredentialCreationOptionsJSON>('passkeys/register/options', {
        kind: adding ?? 'passkey',
        password: password || undefined,
        code: code || undefined,
      });
      setPassword('');
      setCode('');
      const response = await startRegistration({ optionsJSON: options });
      await auth.post('passkeys/register', { name: name.trim(), response });
      if (security) toast.success(t('profile.securityKeyAdded'), { description: t('profile.securityKeyAddedLine') });
      else toast.success(t('profile.passkeyAdded'), { description: t('profile.useItToSignIn') });
      close();
      setName('');
      keys.refetch();
      onAdded();
    } catch (e) {
      // an account with nothing to type signs in again first: asked in that dialog, in place of this one
      if (asksToSignInAgain(e)) return close();
      const msg =
        e instanceof ApiError ? e.message : (e as Error).name === 'NotAllowedError' ? t('profile.itWasCancelledOrTook') : words(e);
      toast.error(security ? t('profile.theSecurityKeyWasNotAdded') : t('profile.thePasskeyWasNotAdded'), { description: msg });
    } finally {
      setWorking(false);
    }
  };
  const rows = keys.value ?? [];
  return (
    <Section
      title={t('profile.passkeysAndKeys')}
      // a line that was a facts line once: it starts in lower case
      description={<span className="block first-letter:uppercase">{t('profile.yourDeviceSLockSigns')}</span>}
      actions={
        <>
          <Why why={supported ? undefined : t('profile.thisBrowserCannotMakePasskeys')}>
            <Button size="sm" variant="outline" onClick={() => setAdding('security_key')} data-enrol="security-key">
              <PlusIcon aria-hidden="true" />
              {t('profile.addASecurityKey')}
            </Button>
          </Why>
          <Why why={supported ? undefined : t('profile.thisBrowserCannotMakePasskeys')}>
            <Button size="sm" variant="outline" onClick={() => setAdding('passkey')} data-enrol="passkey">
              <PlusIcon aria-hidden="true" />
              {t('profile.addAPasskey')}
            </Button>
          </Why>
        </>
      }
    >
      <ul className="grid gap-3" aria-label={t('profile.passkeysAndKeys')}>
        {rows.length ? (
          rows.map((k) => (
            <li key={k.id} className="flex items-start gap-3">
              <span
                aria-hidden="true"
                className="grid size-9 shrink-0 place-items-center rounded-lg border border-border text-mark [&_svg]:size-4"
              >
                {k.kind === 'security_key' ? <KeyIcon /> : <FingerprintIcon />}
              </span>
              <div className="grid min-w-0 gap-0.5">
                <span className="truncate text-ui font-medium">{k.name}</span>
                <span className="text-ui text-muted-foreground">
                  {k.kind === 'security_key' ? t('profile.kindSecurityKey') : t('profile.kindPasskey')} ·{' '}
                  {k.device_type === 'singleDevice' ? (
                    <>{t('profile.keyOnOneDevice')} · </>
                  ) : k.device_type === 'multiDevice' ? (
                    <>{t('profile.keySynced')} · </>
                  ) : null}
                  {t('profile.addedAgo', { ago: ago(k.created_at) })} ·{' '}
                  {k.last_used_at ? t('profile.usedAgo', { ago: ago(k.last_used_at) }) : t('profile.notUsedYet')}
                </span>
              </div>
            </li>
          ))
        ) : (
          <li className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="grid size-9 shrink-0 place-items-center rounded-lg border border-border text-muted-foreground [&_svg]:size-4"
            >
              <FingerprintIcon />
            </span>
            <div className="grid gap-0.5">
              <span className="text-ui font-medium">{keys.loading ? t('profile.readingPasskeys') : t('profile.noPasskeysOrKeysYet')}</span>
              <span className="text-ui text-muted-foreground">{t('profile.aFingerprintAFaceOr')}</span>
            </div>
          </li>
        )}
      </ul>
      <Dialog open={naming} onOpenChange={(o) => !o && close()}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{security ? t('profile.addASecurityKey') : t('profile.addAPasskey')}</DialogTitle>
            <DialogDescription>{security ? t('profile.securityKeyDialogLine') : t('profile.nameItAfterTheDevice')}</DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-5"
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <Field name="name">
              <FieldLabel>{t('profile.name')}</FieldLabel>
              <Input
                value={name}
                onChange={(e) => setName(e.currentTarget.value)}
                placeholder={security ? t('profile.securityKeyNameExamples') : t('profile.macbookIphoneYubikey')}
                autoFocus
              />
            </Field>
            {asksPassword(user) ? (
              <Field name="password">
                <FieldLabel>{passwordWord(user)}</FieldLabel>
                <PasswordInput
                  value={password}
                  onChange={(e) => setPassword(e.currentTarget.value)}
                  autoComplete="current-password"
                  messages={PASSWORD_WORDS()}
                />
              </Field>
            ) : null}
            {user.totp_enabled ? (
              <Field name="code">
                <FieldLabel>{asksPassword(user) ? t('profile.orACodeFromYour') : t('profile.aCodeFromYourAuthenticator')}</FieldLabel>
                <Input
                  value={code}
                  onChange={(e) => setCode(e.currentTarget.value)}
                  autoComplete="one-time-code"
                  placeholder={t('profile.rARecovery')}
                  className="font-mono"
                />
              </Field>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>
                {t('profile.cancel')}
              </Button>
              <Button type="submit" disabled={needsProof && !password && !code} working={working}>
                {t('profile.continue')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Section>
  );
}
