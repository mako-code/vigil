/**
 * What break-glass and the super admin handover ask before they act. Every other proof in Vigil takes any one of what
 * an account has; these two ask for everything it has, together (Core's `strongProof`, auth-extra.ts): the password
 * and a second step where the account has both, never a recovery code. Core says which of them this account is asked
 * for (`asks`, from `GetBreakGlass` and `GetSuperAdminHandover`), and the fields here are exactly those:
 *
 *   password                the password field
 *   code                    the code field (six digits from the authenticator app)
 *   key, with a code        a button that takes a touch of the passkey or security key in place of the code
 *   key, with no code       no field: the dialog's own button asks for the touch as it goes on
 *   recent                  nothing to give: the sign-in of the last ten minutes is the proof (Core says when it is too
 *                           old, and the page offers to sign in again)
 *
 * `useStrongProof` holds what was typed, says what the dialog's button still waits for (for its `<Why>`), and collects
 * the proof to send; `StrongProofFields` draws the fields.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/etro/ui/field';
import { FingerprintIcon } from '@/etro/ui/icons';
import { Input } from '@/etro/ui/input';
import { PasswordInput } from '@/etro/ui/password-input';
import { proveWithKey } from '../lib/key-proof';
import { t } from '../i18n';
import { Why } from './why';

export type StrongAsks = { password: boolean; code: boolean; key: boolean; recent: boolean };
/** before Core has said: nothing is asked for yet, and nothing is sent */
export const NO_STRONG_ASKS: StrongAsks = { password: false, code: false, key: false, recent: false };

type Sent = { password?: string; code?: string; assertion?: object };

export function useStrongProof(asks: StrongAsks, open: boolean) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  useEffect(() => {
    if (!open) return;
    setPassword('');
    setCode('');
  }, [open]);
  const noPassword = asks.password && !password ? t('security.proofNeedsPassword') : undefined;
  return {
    asks,
    password,
    setPassword,
    code,
    setCode,
    /** what the dialog's button still waits for: said on it, never by disabling it */
    missing:
      noPassword ?? (asks.code && !code.trim() ? (asks.key ? t('security.proofNeedsCodeOrKey') : t('security.proofNeedsCode')) : undefined),
    /** what a touch of the key (in place of the code) still waits for */
    missingForKey: noPassword,
    /**
     * The proof to send: what was typed, and a touch of the key when `touch` says so or when a key is the account's
     * only second step. The touch is asked for here, so it throws what the browser throws (cancelled, timed out).
     */
    collect: async (touch = false): Promise<Sent> => ({
      ...(asks.password ? { password } : {}),
      ...(asks.key && (touch || !asks.code)
        ? { assertion: (await proveWithKey({ strong: true })) as object }
        : asks.code
          ? { code: code.trim() }
          : {}),
    }),
  };
}

export function StrongProofFields({
  proof,
  busy,
  whyNotYet,
  onTouch,
}: {
  proof: ReturnType<typeof useStrongProof>;
  busy: boolean;
  /** what else the dialog waits for before a touch may start it (a reason, a choice), if anything */
  whyNotYet?: string;
  /** the touch of a key in place of the code: the dialog goes on with it */
  onTouch: () => void;
}) {
  const { asks } = proof;
  return (
    <>
      {asks.password && (asks.code || asks.key) ? (
        <p className="text-ui text-muted-foreground" data-strong-proof="both">
          {t('security.proofAsksBoth')}
        </p>
      ) : null}
      {asks.password ? (
        <Field>
          <FieldLabel>{t('security.yourPassword')}</FieldLabel>
          <PasswordInput
            value={proof.password}
            onChange={(e) => proof.setPassword(e.currentTarget.value)}
            autoComplete="current-password"
            data-strong-proof="password"
            messages={{ shown: t('login.passwordShown'), hidden: t('login.passwordHidden'), capsLock: t('login.capsLockIsOn') }}
          />
        </Field>
      ) : null}
      {asks.code ? (
        <Field>
          <FieldLabel>{t('security.yourCode')}</FieldLabel>
          <Input
            value={proof.code}
            onChange={(e) => proof.setCode(e.currentTarget.value)}
            className="font-mono"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="123 456" // i18n-ignore: the shape of a code
            data-strong-proof="code"
          />
          <FieldDescription>{t('security.proofNoRecoveryCode')}</FieldDescription>
        </Field>
      ) : null}
      {asks.key && asks.code ? (
        <div>
          <Why why={busy ? undefined : (whyNotYet ?? proof.missingForKey)}>
            <Button variant="outline" size="sm" data-strong-proof="key" disabled={busy} onClick={onTouch}>
              <FingerprintIcon aria-hidden="true" />
              {t('security.proofUseKeyInstead')}
            </Button>
          </Why>
        </div>
      ) : null}
      {asks.key && !asks.code ? (
        <p className="text-ui text-muted-foreground" data-strong-proof="key-next">
          {t('security.proofThenYourKey')}
        </p>
      ) : null}
      {asks.recent ? (
        <p className="text-ui text-muted-foreground" data-strong-proof="recent">
          {t('security.proofIsRecentSignIn')}
        </p>
      ) : null}
    </>
  );
}
