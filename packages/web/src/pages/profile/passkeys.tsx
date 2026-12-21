/**
 * Passkeys and security keys on Your account › Sign-in: the ones the account has, each with what it is (a passkey,
 * which signs in on its own, or a security key, which is a second step only) and whether it stays on one device or is
 * synced, renamed in place or removed after a proof. Two ways to add: Add a passkey (this device or a phone: its lock
 * signs you in) and Add a security key (a hardware key you plug in or tap: nothing is stored on it, and it follows
 * your password). Both are named after what keeps them, proven first (your password, a code, or a touch of a key the
 * account already has), then made by the browser.
 */
import { useState } from 'react';
import { browserSupportsWebAuthn, startRegistration, type PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldLabel } from '@/etro/ui/field';
import { FingerprintIcon, KeyIcon, PlusIcon } from '@/etro/ui/icons';
import { Input } from '@/etro/ui/input';
import { PasswordInput } from '@/etro/ui/password-input';
import { toast } from '@/etro/ui/toast';
import { auth, ApiError } from '../../lib/api';
import { asksToSignInAgain } from '../../lib/sign-in-again';
import { proveWithKey } from '../../lib/key-proof';
import type { Read } from '../../lib/reads';
import { ago } from '../../lib/format';
import { Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { Why } from '../../components/why';
import { t } from '../../i18n';
import { PASSWORD_WORDS } from '../../lib/sign-in-info';
import { act } from '../settings/kit';
import { asksPassword, Dots, focusWanting, InlineEdit, passwordWord, proofWords, Reauth, Row, Wants, words, type Me } from './parts';

/** what was added: a passkey signs in on its own, a security key is a second step after the password */
export type KeyKind = 'passkey' | 'security_key';
export interface PasskeyRow {
  id: string;
  name: string;
  created_at: number;
  last_used_at?: number;
  /** how it was added (one added before kinds were kept is a passkey) */
  kind?: KeyKind;
  /** whether it stays on the device that made it or is synced, as its authenticator said (unknown for an older one) */
  device_type?: 'singleDevice' | 'multiDevice';
}
const kindOf = (k: Pick<PasskeyRow, 'kind'>): KeyKind => (k.kind === 'security_key' ? 'security_key' : 'passkey');
/** what a credential is, in words: its kind, and where it lives when its authenticator said */
const keyFacts = (k: PasskeyRow) => [
  kindOf(k) === 'security_key' ? t('profile.kindSecurityKey') : t('profile.kindPasskey'),
  k.device_type === 'singleDevice' ? t('profile.keyOnOneDevice') : k.device_type === 'multiDevice' ? t('profile.keySynced') : undefined,
];

export function Passkeys({ me, keys, onChanged }: { me: Me; keys: Read<PasskeyRow[]>; onChanged: () => void }) {
  const [adding, setAdding] = useState<KeyKind | null>(null);
  const [dropping, setDropping] = useState<PasskeyRow | null>(null);
  const [supported] = useState(() => browserSupportsWebAuthn());
  const rows = keys.value ?? [];
  const changed = () => {
    keys.refetch();
    onChanged();
  };
  const cannot = supported ? undefined : t('profile.thisBrowserCannotMakePasskeys');
  return (
    <Section
      id="profile-passkeys"
      className="scroll-mt-24"
      title={t('profile.passkeysAndKeys')}
      // a line that was a facts line once: it starts in lower case
      description={<span className="block first-letter:uppercase">{t('profile.yourDeviceSLockSigns')}</span>}
      actions={
        <>
          <Why why={cannot}>
            <Button size="sm" variant="outline" onClick={() => setAdding('security_key')} data-passkey="add-security-key">
              <PlusIcon aria-hidden="true" />
              {t('profile.addASecurityKey')}
            </Button>
          </Why>
          <Why why={cannot}>
            <Button size="sm" variant="outline" onClick={() => setAdding('passkey')} data-passkey="add">
              <PlusIcon aria-hidden="true" />
              {t('profile.addAPasskey')}
            </Button>
          </Why>
        </>
      }
      flush
    >
      {keys.fault ? (
        <div className="p-3">
          <FaultNotice of={keys} />
        </div>
      ) : (
        <ul className="divide-y divide-border" aria-label={t('profile.passkeysAndKeys')}>
          {rows.length ? (
            rows.map((k) => (
              <Row
                key={k.id}
                data-passkey-row={k.id}
                data-key-kind={kindOf(k)}
                icon={kindOf(k) === 'security_key' ? KeyIcon : FingerprintIcon}
                on
                headline={
                  <InlineEdit
                    label={t('profile.passkeyName')}
                    value={k.name}
                    onCommit={async (v) => {
                      const r = await act(() => auth.post('passkeys/rename', { id: k.id, name: v }));
                      keys.refetch();
                      return !!r;
                    }}
                  />
                }
                line={
                  <Dots
                    items={[
                      ...keyFacts(k),
                      t('profile.addedAgo', { ago: ago(k.created_at) }),
                      k.last_used_at ? t('profile.usedAgo', { ago: ago(k.last_used_at) }) : t('profile.notUsedYet'),
                    ]}
                  />
                }
                actions={
                  <Button size="sm" variant="ghost" onClick={() => setDropping(k)}>
                    {t('profile.remove')}
                  </Button>
                }
              />
            ))
          ) : (
            <Row
              icon={FingerprintIcon}
              headline={keys.loading ? t('profile.readingPasskeys') : t('profile.noPasskeysOrKeysYet')}
              line={t('profile.aFingerprintAFaceOr')}
            />
          )}
        </ul>
      )}
      <AddKey
        me={me}
        kind={adding ?? 'passkey'}
        open={!!adding}
        hasKey={rows.length > 0}
        onClose={() => setAdding(null)}
        onAdded={changed}
      />
      <Reauth
        open={!!dropping}
        title={t('profile.removeName', { name: dropping?.name ?? t('profile.thePasskey') })}
        body={dropping && kindOf(dropping) === 'security_key' ? t('profile.securityKeyStopsLine') : t('profile.itStopsSigningYouIn')}
        confirm={t('profile.remove')}
        hasPassword={asksPassword(me)}
        passwordLabel={passwordWord(me)}
        hasTotp={!!me.totp_enabled}
        // a key the account has proves it too (the one being removed as well: it is still the account's until it goes)
        hasKey={rows.length > 0}
        danger
        onClose={() => setDropping(null)}
        onConfirm={async (proof) => {
          const security = !!dropping && kindOf(dropping) === 'security_key';
          const r = await act(
            () => auth.post('passkeys/delete', { id: dropping!.id, ...proof }),
            security ? t('profile.securityKeyRemoved') : t('profile.passkeyRemoved'),
          );
          if (r) changed();
          return !!r;
        }}
      />
    </Section>
  );
}

/**
 * Add a passkey or a security key: its name, a proof where the account asks one (your password, a code, or a touch of
 * a key the account already has), then the browser's own prompt. A security key's dialog says plainly what it is: a
 * second step, never a sign-in on its own.
 */
function AddKey({
  me,
  kind,
  open,
  hasKey,
  onClose,
  onAdded,
}: {
  me: Me;
  kind: KeyKind;
  open: boolean;
  hasKey: boolean;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [working, setWorking] = useState(false);
  const security = kind === 'security_key';
  const fields = asksPassword(me) || !!me.totp_enabled;
  // Continue always acts: pressed with no password or code typed, the dialog says which it wants
  const [tried, setTried] = useState(false);
  const missing = tried && fields && !password && !code;
  const close = () => {
    setPassword('');
    setCode('');
    setTried(false);
    onClose();
  };
  /** `withKey`: the proof is a touch of a key the account already has, in place of what is typed */
  const add = async (form: HTMLFormElement | null, withKey = false) => {
    if (working) return;
    // nothing to type, and a key the account has: Continue asks for its touch
    const touch = withKey || (!fields && hasKey);
    if (!touch && fields && !password && !code) {
      setTried(true);
      if (form) focusWanting(form);
      return;
    }
    setWorking(true);
    try {
      const proof = touch
        ? { assertion: await proveWithKey() }
        : { password: password || undefined, code: code.replace(/\s+/g, '') || undefined };
      const options = await auth.post<PublicKeyCredentialCreationOptionsJSON>('passkeys/register/options', { kind, ...proof });
      setPassword('');
      setCode('');
      const response = await startRegistration({ optionsJSON: options });
      await auth.post('passkeys/register', { name: name.trim(), response });
      if (security) toast.success(t('profile.securityKeyAdded'), { description: t('profile.securityKeyAddedLine') });
      else toast.success(t('profile.passkeyAdded'), { description: t('profile.useItToSignIn') });
      close();
      setName('');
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
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent showCloseButton={false} data-add-passkey={kind}>
        <DialogHeader>
          <DialogTitle>{security ? t('profile.addASecurityKey') : t('profile.addAPasskey')}</DialogTitle>
          <DialogDescription>{security ? t('profile.securityKeyDialogLine') : t('profile.nameItAfterTheDevice')}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            void add(e.currentTarget);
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
          {asksPassword(me) ? (
            <Field name="password" invalid={missing}>
              <FieldLabel>{passwordWord(me)}</FieldLabel>
              <PasswordInput
                value={password}
                onChange={(e) => setPassword(e.currentTarget.value)}
                autoComplete="current-password"
                aria-invalid={missing || undefined}
                messages={PASSWORD_WORDS()}
              />
            </Field>
          ) : null}
          {me.totp_enabled ? (
            <Field name="code" invalid={missing}>
              <FieldLabel>{asksPassword(me) ? t('profile.orACodeFromYour') : t('profile.aCodeFromYourAuthenticator')}</FieldLabel>
              <Input
                value={code}
                onChange={(e) => setCode(e.currentTarget.value)}
                aria-invalid={missing || undefined}
                autoComplete="one-time-code"
                placeholder={t('profile.rARecovery')}
                className="font-mono"
              />
            </Field>
          ) : null}
          <Wants words={missing ? proofWords(asksPassword(me), !!me.totp_enabled) : undefined} />
          {hasKey && fields ? (
            <div className="grid gap-2">
              <p className="text-ui text-muted-foreground">{t('profile.orUseAKeyToConfirm')}</p>
              <div>
                <Button type="button" variant="outline" size="sm" onClick={() => void add(null, true)} data-proof="key">
                  <FingerprintIcon aria-hidden="true" />
                  {t('profile.useAKeyToConfirm')}
                </Button>
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>
              {t('profile.cancel')}
            </Button>
            <Button type="submit" working={working}>
              {t('profile.continue')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
